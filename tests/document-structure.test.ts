import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { compileMarkdownToAst } from '../src/engine/markdownParser.js';
import { collectCodeBlocks } from '../src/engine/codeExport.js';
import { renderPdf } from '../src/engine/render.js';
import { generatePdfInputSchema } from '../src/schemas/ast.js';
import { invalidateComponentSchemaCache, validatePdfAst } from '../src/engine/validate.js';

async function inspectRenderedPages(pdfBytes: Buffer): Promise<Array<{ width: number; height: number; text: string }>> {
  const task = getDocument({
    data: new Uint8Array(pdfBytes),
    useSystemFonts: false,
    isEvalSupported: false,
    standardFontDataUrl: `${path.resolve('node_modules/pdfjs-dist/standard_fonts')}${path.sep}`
  });
  const pdf = await task.promise;
  const pages: Array<{ width: number; height: number; text: string }> = [];
  for (let i = 1; i <= pdf.numPages; i += 1) {
    const page = await pdf.getPage(i);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    pages.push({
      width: Math.round(viewport.width),
      height: Math.round(viewport.height),
      text: content.items.map((item) => ('str' in item ? item.str : '')).join(' ')
    });
  }
  await task.destroy();
  return pages;
}

test('compileMarkdownToAst deterministically compiles headings, alerts, lists, tables, quotes, and code blocks without HTML execution', () => {
  const md = [
    '# Executive Summary',
    '',
    'Revenue grew **28% YoY** across enterprise accounts.',
    '',
    '> [!WARNING] Latency SLA',
    '> Keep P99 below `150ms` in multi-region clusters.',
    '',
    '- [x] Enable TLS 1.3',
    '- [ ] Complete DR drill',
    '',
    '| Region | ARR |',
    '| :--- | ---: |',
    '| NA | $1.2M |',
    '| EMEA | $850k |',
    '',
    '```typescript',
    'export const ready = true;',
    '```'
  ].join('\n');

  const ast = compileMarkdownToAst(md);
  const types = ast.map((n) => n.type);
  assert.deepEqual(types, ['SectionTitle', 'Text', 'Callout', 'BulletList', 'DataTable', 'CodeBlock']);

  // Code export also discovers fenced blocks inside Markdown nodes
  const exported = collectCodeBlocks([{ type: 'Markdown', markdown: md }]);
  assert.equal(exported.length, 1);
  assert.equal(exported[0]?.language, 'typescript');
});

test('compileMarkdownToAst does not treat fenced code with an info string as a closing fence', () => {
  const ast = compileMarkdownToAst([
    '```markdown',
    '```typescript',
    'const ready = true;',
    '```',
    ''
  ].join('\n'));
  const code = ast.find((node) => node.type === 'CodeBlock');
  assert.ok(code && code.type === 'CodeBlock');
  assert.equal(code.code, '```typescript\nconst ready = true;');
});

test('renders CoverPage, auto TableOfContents, Watermark, Markdown, and mixed portrait + landscape Section appendix', async () => {
  invalidateComponentSchemaCache();
  const rawDoc = {
    filename: 'board-deck-report',
    settings: {
      locale: 'en-US',
      watermark: { text: 'CONFIDENTIAL', opacity: 0.08 }
    },
    fixedHeader: { text: 'BOARD REPORT Q4' },
    fixedFooter: { showPageNumbers: true },
    content: [
      {
        type: 'CoverPage',
        eyebrow: 'ANNUAL ARCHITECTURE REVIEW',
        title: 'Platform Modernization 2026',
        subtitle: 'Reliability, Security & AI Agent Workflows',
        meta: [
          { label: 'Prepared by', value: 'Principal Architecture' },
          { label: 'Classification', value: 'Board Confidential' }
        ],
        footerNote: 'Fiscal Year 2026'
      },
      { type: 'TableOfContents', title: 'Contents' },
      {
        type: 'Markdown',
        markdown: '## Cloud Topology\n\nAll workloads run on **zero-trust** meshes.\n\n### Edge Ingress\n\nProtected via `net.BlockList`.'
      },
      {
        type: 'Section',
        orientation: 'landscape',
        children: [
          { type: 'SectionTitle', title: 'Wide Financial Matrix', level: 1, autoNumber: true },
          {
            type: 'DataTable',
            columns: [
              { key: 'q1', label: 'Q1' },
              { key: 'q2', label: 'Q2' },
              { key: 'q3', label: 'Q3' },
              { key: 'q4', label: 'Q4' }
            ],
            rows: [{ q1: '100', q2: '120', q3: '140', q4: '180' }]
          }
        ]
      }
    ]
  };

  const validation = validatePdfAst(rawDoc);
  assert.equal(validation.valid, true, JSON.stringify(validation.errors));

  const parsed = generatePdfInputSchema.parse(rawDoc);
  const rendered = await renderPdf(parsed);
  assert.ok(rendered.pageCount >= 3);

  const pages = await inspectRenderedPages(rendered.bytes);
  // Page 1: CoverPage (portrait: width < height, suppresses fixedHeader)
  assert.ok(pages[0]!.width < pages[0]!.height);
  assert.match(pages[0]!.text, /Platform Modernization 2026/);
  assert.doesNotMatch(pages[0]!.text, /BOARD REPORT Q4/);

  // Body page: TableOfContents lists both Markdown headings and Section headings, plus Watermark
  const bodyText = pages.slice(1).map((p) => p.text).join(' ');
  assert.match(bodyText, /Contents/);
  assert.match(bodyText, /Cloud Topology/);
  assert.match(bodyText, /Wide Financial Matrix/);
  assert.match(bodyText, /CONFIDENTIAL/);

  // Last page: Landscape Section (width > height!)
  const lastPage = pages[pages.length - 1]!;
  assert.ok(lastPage.width > lastPage.height, `Expected landscape page width (${lastPage.width}) > height (${lastPage.height})`);
});

test('automatically gives a Flowchart with a wide branch layer its own landscape page', async () => {
  const branches = [
    'Validación y autorización',
    'Generación de documento',
    'Inspección de salida',
    'Registro de resultado',
    'Entrega al cliente',
    'Notificación de error'
  ].map((label, index) => ({
    id: `branch-${index}`,
    label,
    kind: 'process' as const
  }));
  const rawDoc = {
    filename: 'flowchart-auto-landscape',
    content: [{
      type: 'Flowchart',
      title: 'Proceso con varias salidas',
      direction: 'vertical',
      nodes: [{ id: 'decision', label: '¿Qué resultado corresponde?', kind: 'decision' }, ...branches],
      edges: branches.map((node) => ({ from: 'decision', to: node.id, style: 'solid' }))
    }]
  };
  const parsed = generatePdfInputSchema.parse(rawDoc);
  const rendered = await renderPdf(parsed);
  const pages = await inspectRenderedPages(rendered.bytes);

  assert.equal(pages.length, 1);
  assert.ok(pages[0]!.width > pages[0]!.height);
  const pageText = pages[0]!.text.replace(/\s+/g, ' ');
  for (const branch of branches) assert.ok(pageText.includes(branch.label), `Missing branch label: ${branch.label}`);
  assert.deepEqual(rendered.warnings, []);
});

test('keeps a Flowchart with compact branches on the configured portrait page', async () => {
  const rawDoc = {
    filename: 'flowchart-portrait-branches',
    content: [{
      type: 'Flowchart',
      title: 'Proceso con dos salidas',
      direction: 'vertical',
      nodes: [
        { id: 'decision', label: '¿Aprobado?', kind: 'decision' },
        { id: 'yes', label: 'Aprobado', kind: 'process' },
        { id: 'no', label: 'Revisar', kind: 'process' }
      ],
      edges: [
        { from: 'decision', to: 'yes', label: 'sí', style: 'solid' },
        { from: 'decision', to: 'no', label: 'no', style: 'solid' }
      ]
    }]
  };
  const parsed = generatePdfInputSchema.parse(rawDoc);
  const rendered = await renderPdf(parsed);
  const pages = await inspectRenderedPages(rendered.bytes);

  assert.equal(pages.length, 1);
  assert.ok(pages[0]!.width < pages[0]!.height);
  assert.match(pages[0]!.text, /Aprobado/);
  assert.match(pages[0]!.text, /Revisar/);
});
