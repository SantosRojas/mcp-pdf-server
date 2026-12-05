// End-to-end smoke test: starts the built MCP server over stdio, exercises every
// tool with real payloads and verifies the generated artifacts with pdf-lib and pdfjs-dist.
// Run after `npm run build`: node tests/e2e-smoke.mjs
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import 'dotenv/config';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { Client } from '@modelcontextprotocol/client';
import { PDFDocument } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outputDir = path.join(root, 'output');
const failures = [];
let checks = 0;

// Extracts the text drawn on each page using pdfjs-dist (supports both embedded TrueType
// CID fonts like Inter/JetBrains Mono and Base14 PDF fonts across Windows/macOS/Linux).
async function pdfPageTexts(filePath) {
  const bytes = new Uint8Array(await fs.readFile(filePath));
  const task = getDocument({
    data: bytes,
    useSystemFonts: false,
    isEvalSupported: false,
    standardFontDataUrl: `${path.join(root, 'node_modules', 'pdfjs-dist', 'standard_fonts')}${path.sep}`
  });
  const pdf = await task.promise;
  const pages = [];
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent();
    const text = content.items.map((item) => ('str' in item ? item.str : '')).join(' ');
    pages.push({ page: pageNumber, text });
  }
  await task.destroy();
  return pages;
}

function check(label, condition, detail) {
  checks += 1;
  if (condition) {
    console.log(`  ok   ${label}`);
  } else {
    failures.push({ label, detail });
    console.log(`  FAIL ${label}${detail ? ` -> ${JSON.stringify(detail)}` : ''}`);
  }
}

function payload(result) {
  const text = result?.content?.find((item) => item.type === 'text')?.text;
  if (!text) throw new Error(`Respuesta MCP sin texto: ${JSON.stringify(result)}`);
  return JSON.parse(text);
}

async function call(client, name, args) {
  const result = await client.callTool({ name, arguments: args });
  return { isError: Boolean(result.isError), body: payload(result) };
}

async function inspectPdf(filePath) {
  const bytes = await fs.readFile(filePath);
  const pdf = await PDFDocument.load(bytes);
  return { bytes: bytes.length, pages: pdf.getPageCount(), title: pdf.getTitle() };
}

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.join(root, 'dist', 'index.js')],
  cwd: root,
  env: {
    ...process.env,
    PDF_MCP_TRANSPORT: 'stdio',
    PDF_MCP_OUTPUT_DIR: outputDir,
    PDF_MCP_ALLOWED_DIRS: '',
    PDF_MCP_ALLOW_ANY_PATH: 'false',
    PDF_MCP_ASSET_DIR: path.join(root, 'assets'),
    PDF_MCP_FONT_DIR: path.join(root, 'assets', 'fonts')
  },
  stderr: 'pipe'
});

const client = new Client({ name: 'mcp-pdf-e2e', version: '1.0.0' });
let serverErrors = '';
transport.stderr?.on('data', (chunk) => { serverErrors += chunk.toString(); });

try {
  await client.connect(transport);
  console.log('Conectado al servidor MCP por stdio.');

  const tools = await client.listTools();
  const names = tools.tools.map((tool) => tool.name).sort();
  check('expone las 7 herramientas esperadas', names.length === 7 && names.includes('generate_pdf') && names.includes('inspect_pdf') && names.includes('get_pdf_server_info') && names.includes('list_pdfs'), names);

  const info = await call(client, 'get_pdf_server_info', {});
  check('get_pdf_server_info describe workspace, fuentes y capacidades', !info.isError && info.body.success === true && Array.isArray(info.body.output?.allowedRoots), info.body);

  const catalog = await call(client, 'list_pdf_components', { category: 'all' });
  check('list_pdf_components responde el catálogo', !catalog.isError && catalog.body.componentCount >= 19, catalog.body.componentCount);

  const example = JSON.parse(await fs.readFile(path.join(root, 'examples', 'monthly-sales-report.json'), 'utf8'));

  const validation = await call(client, 'validate_pdf_ast', example);
  check('validate_pdf_ast acepta el ejemplo', !validation.isError && validation.body.valid === true, validation.body.errors);

  const generated = await call(client, 'generate_pdf', { ...example, filename: 'e2e-informe-ventas', overwrite: true });
  check('generate_pdf genera el informe de ejemplo con path y relativePath', !generated.isError && generated.body.success === true && typeof generated.body.relativePath === 'string', generated.body);
  const inspectedViaTool = await call(client, 'inspect_pdf', { filePath: generated.body.path });
  check('inspect_pdf devuelve metadatos y detalle de páginas', !inspectedViaTool.isError && inspectedViaTool.body.success === true && inspectedViaTool.body.pages > 0, inspectedViaTool.body);
  const report = await inspectPdf(generated.body.path);
  check('el informe es un PDF con páginas', report.pages > 0 && report.bytes > 1000, report);
  check('los metadatos del PDF se aplicaron', report.title === example.metadata.title, report.title);

  const annexDoc = {
    filename: 'e2e-anexo',
    theme: { preset: 'modern_minimal' },
    metadata: { title: 'Anexo de prueba', author: 'E2E' },
    content: [
      { type: 'DocumentHeader', title: 'Anexo' },
      { type: 'Text', text: 'Documento auxiliar para probar **merge_pdfs**.' },
      { type: 'Flowchart', title: 'Flujo de prueba', nodes: [{ id: 'inicio', label: 'Solicitud recibida', kind: 'start' }, { id: 'valida', label: 'Datos completos', kind: 'decision' }, { id: 'ok', label: 'Documento emitido', kind: 'end' }], edges: [{ from: 'inicio', to: 'valida' }, { from: 'valida', to: 'ok', label: 'sí' }], caption: 'Diagrama de flujo de prueba.' },
      { type: 'QRCode', value: 'https://example.com/anexo', caption: 'QR de prueba' }
    ],
    overwrite: true
  };
  const annex = await call(client, 'generate_pdf', annexDoc);
  check('generate_pdf acepta un AST mínimo con QR e Inter por defecto', !annex.isError && annex.body.success === true, annex.body);

  const listed = await call(client, 'list_pdfs', { recursive: true, limit: 50 });
  check('list_pdfs localiza los PDFs generados', !listed.isError && listed.body.count >= 2 && listed.body.files.some((f) => f.filename === 'e2e-informe-ventas.pdf'), listed.body.count);

  const merged = await call(client, 'merge_pdfs', {
    filePaths: [generated.body.filename, annex.body.filename],
    outputFilename: 'e2e-merged',
    overwrite: true
  });
  check('merge_pdfs combina ambos documentos', !merged.isError && merged.body.success === true, merged.body);
  const mergedPdf = await inspectPdf(merged.body.path);
  check('el PDF combinado suma las páginas', mergedPdf.pages === generated.body.pages + annex.body.pages, mergedPdf);

  const pages = await pdfPageTexts(generated.body.path);
  const page1 = pages.find((item) => item.page === 1)?.text ?? '';
  const page2 = pages.find((item) => item.page === 2)?.text ?? '';
  check('la página 1 no deja cabecera de tabla huérfana', !page1.includes('Participación') && !page1.includes('Desempeño por canal'), page1.slice(-240));
  check('la sección 3 arranca en la página 2 con cabecera y filas', page2.includes('Desempeño por canal') && page2.includes('Participación') && page2.includes('Tiendas'), page2.slice(0, 320));
  const annexText = (await pdfPageTexts(annex.body.path)).map((item) => item.text).join(' ');
  check('el Flowchart dibuja las etiquetas de sus nodos', annexText.includes('Solicitud recibida') && annexText.includes('Documento emitido'), annexText.slice(-240));

  const traversal = await call(client, 'generate_pdf', { ...example, filename: 'e2e-escape', outputDir: '..', overwrite: true });
  check('el sandbox rechaza outputDir fuera del workspace permitido', traversal.isError && JSON.stringify(traversal.body).includes('PATH_OUTSIDE_SANDBOX'), traversal.body);

  const invalid = await call(client, 'validate_pdf_ast', { filename: 'x', content: [{ type: 'Text', text: 'hola', onClick: 'alert(1)' }] });
  check('validate_pdf_ast reporta propiedades no permitidas', !invalid.isError && invalid.body.valid === false, invalid.body.errors);
} finally {
  await client.close().catch(() => undefined);
}

if (serverErrors.trim()) {
  console.log('\nstderr del servidor:');
  console.log(serverErrors.trim());
}

console.log(`\n${checks - failures.length}/${checks} comprobaciones correctas.`);
if (failures.length > 0) {
  console.error(`Fallaron ${failures.length} comprobaciones.`);
  process.exitCode = 1;
} else {
  console.log(`PDFs en: ${outputDir}`);
}
