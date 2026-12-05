import path from 'node:path';
import { promises as fs } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { serverRoot } from '../config.js';
import type { InspectPdfInput } from '../schemas/ast.js';
import { defaultWorkspace, type WorkspaceInfo } from '../runtime/workspace.js';
import { resolveExistingPdf } from '../utils/files.js';
import { displayPath } from '../utils/paths.js';
import { AppError } from '../utils/errors.js';

export interface PageInspection {
  page: number;
  width: number;
  height: number;
  orientation: 'portrait' | 'landscape';
  charCount?: number;
  wordCount?: number;
  fillEstimate?: 'empty' | 'sparse' | 'moderate' | 'dense';
  textBoundsCoveragePercent?: number;
  minTextGapPt?: number;
  maxTextGapPt?: number;
  textPreview?: string;
}

export interface LayoutDiagnostic {
  code: 'EMPTY_PAGE' | 'SPARSE_TRAILING_PAGE';
  page: number;
  message: string;
}

export interface LayoutSuggestion {
  code: 'LOW_TEXT_OCCUPANCY' | 'LARGE_VERTICAL_GAP' | 'TIGHT_TEXT_SPACING';
  page: number;
  value: number;
  message: string;
}

interface TextLine { baseline: number; height: number }

function measureTextLayout(
  items: readonly unknown[],
  viewport: { width: number; height: number; convertToViewportPoint: (x: number, y: number) => number[] }
): { coveragePercent?: number; minGap?: number; maxGap?: number } {
  const candidates: TextLine[] = [];
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const raw of items) {
    if (!raw || typeof raw !== 'object' || !('str' in raw)) continue;
    const item = raw as { str: unknown; transform?: unknown; width?: unknown; height?: unknown };
    if (typeof item.str !== 'string' || !item.str.trim() || !Array.isArray(item.transform) || item.transform.length < 6) continue;

    const transform = item.transform as number[];
    const x = transform[4];
    const y = transform[5];
    const width = typeof item.width === 'number' ? item.width : 0;
    const fontSize = Math.hypot(transform[2] ?? 0, transform[3] ?? 0);
    const height = typeof item.height === 'number' && item.height > 0 ? item.height : fontSize;
    if (![x, y, width, fontSize, height].every(Number.isFinite) || width <= 0 || fontSize > 40 || height <= 0) continue;

    const corners = [
      viewport.convertToViewportPoint(x!, y!),
      viewport.convertToViewportPoint(x! + width, y!),
      viewport.convertToViewportPoint(x!, y! + height),
      viewport.convertToViewportPoint(x! + width, y! + height)
    ];
    const xs = corners.map((point) => point[0]!);
    const ys = corners.map((point) => point[1]!);
    minX = Math.min(minX, ...xs);
    maxX = Math.max(maxX, ...xs);
    minY = Math.min(minY, ...ys);
    maxY = Math.max(maxY, ...ys);

    const baseline = viewport.convertToViewportPoint(x!, y!)[1]!;
    candidates.push({ baseline, height });
  }

  const coveragePercent = Number.isFinite(minX)
    ? Math.max(0, Math.min(100, ((maxX - minX) * (maxY - minY)) / (viewport.width * viewport.height) * 100))
    : undefined;
  candidates.sort((a, b) => a.baseline - b.baseline);
  const lines: TextLine[] = [];
  for (const candidate of candidates) {
    const previous = lines[lines.length - 1];
    if (previous && Math.abs(previous.baseline - candidate.baseline) <= 1.5) {
      previous.height = Math.max(previous.height, candidate.height);
    } else {
      lines.push(candidate);
    }
  }
  const bodyLines = lines
    .filter((line) => line.baseline >= 56 && line.baseline <= viewport.height - 56);
  let minGap = Number.POSITIVE_INFINITY;
  let maxGap = Number.NEGATIVE_INFINITY;
  for (let index = 1; index < bodyLines.length; index += 1) {
    const previous = bodyLines[index - 1]!;
    const current = bodyLines[index]!;
    const gap = current.baseline - current.height - previous.baseline;
    minGap = Math.min(minGap, gap);
    maxGap = Math.max(maxGap, gap);
  }
  return {
    ...(coveragePercent === undefined ? {} : { coveragePercent }),
    ...(Number.isFinite(minGap) ? { minGap, maxGap } : {})
  };
}

function classifyFill(chars: number): 'empty' | 'sparse' | 'moderate' | 'dense' {
  if (chars === 0) return 'empty';
  if (chars < 120) return 'sparse';
  if (chars < 1_200) return 'moderate';
  return 'dense';
}

/**
 * Inspects an existing PDF so AI agents can verify page count, page orientation/dimensions,
 * extracted text density, and orphan/sparse trailing pages for layout self-correction.
 */
export async function inspectPdfDocument(
  input: InspectPdfInput,
  workspace: WorkspaceInfo = defaultWorkspace()
): Promise<Record<string, unknown>> {
  const sourcePath = await resolveExistingPdf(workspace, input.filePath);
  const bytes = await fs.readFile(sourcePath);
  const maxPages = input.maxPages ?? 30;
  const includeTextPreview = input.includeTextPreview !== false;

  let pdf: PDFDocument;
  let encrypted = false;
  try {
    pdf = await PDFDocument.load(bytes, { ignoreEncryption: false });
  } catch {
    try {
      pdf = await PDFDocument.load(bytes, { ignoreEncryption: true });
      encrypted = true;
    } catch {
      throw new AppError('No se pudo analizar la estructura del archivo PDF.', 'PDF_PARSE_FAILED');
    }
  }

  const totalPages = pdf.getPageCount();
  const inspectedCount = Math.min(totalPages, maxPages);
  const pageList = pdf.getPages().slice(0, inspectedCount);

  const pages: PageInspection[] = pageList.map((page, idx) => {
    const { width, height } = page.getSize();
    const w = Math.round(width * 100) / 100;
    const h = Math.round(height * 100) / 100;
    return {
      page: idx + 1,
      width: w,
      height: h,
      orientation: w > h ? 'landscape' : 'portrait'
    };
  });

  const layoutWarnings: LayoutDiagnostic[] = [];
  const layoutSuggestions: LayoutSuggestion[] = [];
  let textLayerAvailable = false;

  if (!encrypted) {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs').catch(() => null);
    if (pdfjs && typeof pdfjs.getDocument === 'function') {
      const task = pdfjs.getDocument({
        data: new Uint8Array(bytes),
        useSystemFonts: false,
        isEvalSupported: false,
        standardFontDataUrl: `${path.join(serverRoot, 'node_modules', 'pdfjs-dist', 'standard_fonts')}${path.sep}`
      });
      try {
        const doc = await task.promise;
        textLayerAvailable = true;
        for (let i = 0; i < inspectedCount; i += 1) {
          const p = await doc.getPage(i + 1);
          const content = await p.getTextContent();
          const rawText = content.items
            .map((item: unknown) => (item && typeof item === 'object' && 'str' in item ? String((item as { str: unknown }).str) : ''))
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim();
          const nonSpaceChars = rawText.replace(/\s+/g, '').length;
          const words = rawText ? rawText.split(/\s+/).length : 0;
          const target = pages[i]!;
          target.charCount = nonSpaceChars;
          target.wordCount = words;
          target.fillEstimate = classifyFill(nonSpaceChars);
          const viewport = p.getViewport({ scale: 1 });
          const geometry = measureTextLayout(content.items, viewport);
          if (geometry.coveragePercent !== undefined) target.textBoundsCoveragePercent = Math.round(geometry.coveragePercent * 10) / 10;
          if (geometry.minGap !== undefined) target.minTextGapPt = Math.round(geometry.minGap * 10) / 10;
          if (geometry.maxGap !== undefined) target.maxTextGapPt = Math.round(geometry.maxGap * 10) / 10;
          if (includeTextPreview) {
            target.textPreview = rawText.slice(0, 280);
          }
          const pageNumber = i + 1;
          if (pageNumber > 1 && nonSpaceChars > 0 && nonSpaceChars < 250 && (geometry.coveragePercent ?? 100) < 8) {
            layoutSuggestions.push({
              code: 'LOW_TEXT_OCCUPANCY',
              page: pageNumber,
              value: Math.round((geometry.coveragePercent ?? 0) * 10) / 10,
              message: `La página ${pageNumber} tiene poco texto y ocupa ${Math.round((geometry.coveragePercent ?? 0) * 10) / 10}% del área. Si no es una página visual intencional, revisa saltos, márgenes y espaciadores.`
            });
          }
          if ((geometry.maxGap ?? 0) > 48) {
            const gap = Math.round(geometry.maxGap! * 10) / 10;
            layoutSuggestions.push({
              code: 'LARGE_VERTICAL_GAP',
              page: pageNumber,
              value: gap,
              message: `Se detectó un hueco vertical de ${gap} pt entre líneas de texto en la página ${pageNumber}. Puede ser un gráfico o imagen; confirma visualmente si el espacio está justificado.`
            });
          }
          if ((geometry.minGap ?? 0) < -1) {
            const gap = Math.round(geometry.minGap! * 10) / 10;
            layoutSuggestions.push({
              code: 'TIGHT_TEXT_SPACING',
              page: pageNumber,
              value: gap,
              message: `Las líneas de texto parecen superponerse ${Math.abs(gap)} pt en la página ${pageNumber}; revisa lineHeight y tamaño de fuente.`
            });
          }
          if (nonSpaceChars === 0) {
            layoutWarnings.push({
              code: 'EMPTY_PAGE',
              page: i + 1,
              message: `La página ${i + 1} no contiene texto extraíble; verifica si hay un PageBreak innecesario o solo elementos gráficos.`
            });
          }
        }
      } finally {
        await task.destroy().catch(() => undefined);
      }
    }
  }

  if (textLayerAvailable && totalPages >= 2 && inspectedCount === totalPages) {
    const last = pages[pages.length - 1]!;
    const prev = pages[pages.length - 2]!;
    if ((last.charCount ?? 0) > 0 && (last.charCount ?? 0) < 90 && (prev.charCount ?? 0) >= 150) {
      layoutWarnings.push({
        code: 'SPARSE_TRAILING_PAGE',
        page: totalPages,
        message: `La última página (${totalPages}) tiene muy poco contenido (${last.charCount} caracteres); considera compactar márgenes/tablas o ajustar saltos de página para evitar líneas huérfanas.`
      });
    }
  }

  return {
    success: true,
    path: sourcePath,
    relativePath: displayPath(workspace.primaryRoot, sourcePath),
    filename: path.basename(sourcePath),
    bytes: bytes.byteLength,
    sizeHuman: `${(bytes.byteLength / 1024).toFixed(1)} KB`,
    pages: totalPages,
    inspectedPages: inspectedCount,
    encrypted,
    textLayerAvailable,
    metadata: {
      title: pdf.getTitle() ?? null,
      author: pdf.getAuthor() ?? null,
      subject: pdf.getSubject() ?? null,
      keywords: pdf.getKeywords() ?? null
    },
    pageDetails: pages,
    layoutWarnings,
    layoutSuggestions
  };
}
