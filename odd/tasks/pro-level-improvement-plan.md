# Evaluación Integral y Plan de Mejora — `mcp-pdf-server` (Nivel Profesional)

**Fecha de evaluación:** 2026-12-05
**Base evaluada:** `main` @ `0906d3a` (`npm run typecheck` OK; `npm test` 60/60 pruebas pasando)
**Estado:** Implementación autorizada; aplicar correcciones verificadas en slices pequeños y con pruebas de regresión primero. No implementar las propuestas especulativas de workers, nuevas herramientas PDF ni migración MCP sin validar su diseño/API.

### Seguimiento de implementación
- **TDD inicial (2026-12-05):** las pruebas nuevas reprodujeron los fallos de SVG con comentarios XML largos, pérdida de caracteres en `CodeBlock`, recorte de `Flowchart` horizontal, herencia de locale y cierre incorrecto de cercas Markdown. Tras los arreglos, las suites enfocadas pasan (53/53); falta ejecutar la suite completa.
- **Raíces HTTP:** tras reconstruir `dist/`, el cliente de prueba anunció `roots` pero el servidor no envió ninguna petición `roots/list` (`rootsListRequests === 0`). SEC-02 no se reproduce en el transporte HTTP actual y se retira de las correcciones inmediatas; el smoke queda como guardia de regresión.
- **Aplicado:** empaquetado de los archivos usados por MCP Resources; limpieza de sesiones HTTP no inicializadas ante fallos; detección de SVG vía metadata antes de sanitizar el payload completo; preservación de caracteres en `CodeBlock`; altura de `Flowchart` calculada con sus aristas; herencia de `settings.locale` en `DataTable`/`InvoiceSummary`; cierre exacto de cercas Markdown.
- **Seguimiento Flowchart (2026-12-05):** las cajas ahora ajustan su ancho al texto (manteniendo margen y espacio para rombos/paralelogramos); las ramas compactas siguen en vertical y una fila de ramas que supera el ancho imprimible genera el diagrama en una página apaisada aislada. Pruebas nuevas verifican medidas, selección portrait/landscape y orientación real del PDF (una y seis ramas).
- **Diferido:** overflow/paginación de gráficos y ancho mínimo en contenedores estrechos requieren una prueba visual/geométrica que evite una solución que solo comprima contenido. Workers, preview PNG y herramientas PDF nuevas siguen fuera del alcance inmediato.
- **Validación tras seguimiento Flowchart:** `npm test` 69/69, `npm run typecheck`, `npm run build` y `npm run smoke:http` 6/6 pasan. Docker no está instalado en el entorno, así que el build/arranque real de la imagen sigue pendiente.

---

## 1. Diagnóstico Ejecutivo del Proyecto

`mcp-pdf-server` posee una base de ingeniería sólida, bien modularizada y con decisiones arquitectónicas acertadas para un servidor MCP orientado a agentes de IA:

### Fortalezas verificadas en el código actual
- **Seguridad Zero-Eval y contrato AST estricto:** `src/schemas/ast.ts` define 27 componentes tipados con `z.object(...).strict()`, límites por campo/tamaño (`maxInputBytes`, profundidad máxima de 30 niveles en `src/engine/validate.ts`), sin HTML/CSS/JS arbitrario.
- **Pipeline de imágenes endurecido:** `src/engine/imageProcessor.ts` implementa validación SSRF mediante `net.BlockList` para IPv4/IPv6 (incluyendo mapeadas IPv4, Teredo, ULA, link-local, multicast), *DNS pinning* en `https.request`, revalidación de redirecciones, verificación de MIME/bytes, sanitización SVG, preservación de JPEG con `mozjpeg` y caché LRU acotada por SHA-256 (`64` entradas / `64 MiB`).
- **Aislamiento de filesystem multiplataforma:** `src/utils/paths.ts`, `src/utils/files.ts` y `src/runtime/workspace.ts` resuelven rutas canónicas (`realpathSync.native`), soportan `~`, separadores Windows/POSIX, `atomicWrite` con respaldo para filesystems sin hard-links y detección de workspace mediante MCP `roots/list` + `notifications/roots/list_changed`.
- **Calidad editorial y ergonomía MCP:** tokens centralizados (`src/engine/design.ts`), verificación de contraste WCAG AA, fuentes OFL embebidas (`Inter` y `JetBrainsMono` con ligaduras desactivadas), canaleta vectorial no copiable para `CodeBlock` (`src/engine/codeGutter.tsx`), compilador determinista `Markdown` (`src/engine/markdownParser.ts`), 7 herramientas anotadas, 3 *Resources*, 4 *Prompts* y diagnóstico posterior con `inspect_pdf` (`src/tools/inspectPdf.ts`).

### Brechas principales que impiden calificarlo aún como software de nivel profesional/producción
1. **Defectos operativos y de seguridad reales en producción:** los MCP *Resources* fallan en Docker con `ENOENT`; el transporte HTTP permite que clientes remotos declaren `MCP roots` del servidor; hay fugas de instancia `McpServer` en solicitudes `POST` inválidas sin sesión; y el parsing de `Host` / bearer token / *graceful shutdown* en `src/transports/http.ts` presenta fragilidades.
2. **Bugs de fidelidad visual y renderizado en casos límite:** desalineación de resaltado y pérdida de caracteres finales en líneas envueltas de `CodeBlock`; recorte de aristas de retorno en `Flowchart` horizontal; posible desbordamiento de página en `Chart` (`horizontalBar` con hasta 40 etiquetas) y de ancho en `MetricCard` sparkline dentro de `Grid` de 5–6 columnas; y falsos positivos/negativos en `inspect_pdf` al no descontar cabeceras/pies ni detectar operadores gráficos.
3. **Deuda de rendimiento y protocolo MCP v2:** 5 recorridos redundantes del AST y doble compilación Markdown; renderizado síncrono sobre el *event loop* principal sin timeout de cancelación; transporte HTTP todavía anclado al patrón `legacy` en lugar de usar `createMcpHandler` + `toNodeHandler` de `@modelcontextprotocol/server` v2.4.0; y falta de `outputSchema` / `structuredContent`.
4. **Brechas de DevOps, CI/CD, documentación y capacidades PDF avanzadas:** CI ejecuta solo en `ubuntu-latest` sin `smoke`, sin lint/format/coverage ni test de imagen Docker; deriva documental en `.env.example`, `docs/ARCHITECTURE.md` y `docs/technical-specification.md`; código muerto exportado sin cobertura; y ausencia de numeración real de páginas en `TableOfContents`, previsualización visual PNG para agentes multimodales o herramientas complementarias (`split_pdf`, cifrado/protección, extracción estructurada).

---

## 2. Hallazgos Verificados (Evidencia en Código)

### 2.1 Seguridad, Contenedores y Transporte HTTP (Crítico / Alto)

| ID | Severidad | Archivo y referencia | Hallazgo verificado | Impacto |
|---|---|---|---|---|
| **SEC-01** | **Crítica** | `src/resources/register.ts:7-62`<br>`Dockerfile:22-28`<br>`.dockerignore:8` | `readServerFile()` lee `docs/LLM-AGENT-GUIDE.md`, `examples/monthly-sales-report.json` y `examples/invoice-example.json` desde `serverRoot`. `Dockerfile` no copia `docs/` ni `examples/` a `/app`, y `.dockerignore` excluye `examples`. | Todos los MCP Resources (`pdf://guide/workflow`, `pdf://examples/*`) fallan con `ENOENT` dentro del contenedor Docker. |
| **SEC-02** | **No reproducido en HTTP** | `src/server.ts:13-19`<br>`src/runtime/workspace.ts:74-134`<br>`tests/http-smoke.mjs` | `stdio` sí usa `roots/list`; en Streamable HTTP el smoke con un cliente que declara `roots` observó cero peticiones `roots/list`. | La exposición de roots remotos no está demostrada para el transporte HTTP actual. No introducir una opción por transporte hasta reproducir la petición en una integración real. |
| **SEC-03** | **Preventivo; fuga no demostrada** | `src/transports/http.ts:157-194` | Si falla la conexión o el manejo de una solicitud antes de que se inicialice la sesión, antes no se cerraban explícitamente los recursos provisionales. Ahora `runNewSessionRequest()` cierra transport/server salvo que `onsessioninitialized` haya asignado un ID. | Limpieza defensiva cubierta por prueba unitaria de fallos antes y después de inicializar; no se afirma una fuga explotable sin evidencia de heap/integración. |
| **SEC-04** | **Alta; corregido** | `src/engine/imageProcessor.ts:215-236` | La detección anterior inspeccionaba solo 4096 bytes. Ahora se consulta `sharp.metadata()` y, cuando el formato es SVG, se aplica el filtro al texto completo antes de rasterizar. | Prueba de regresión confirma que un `<script>` tras un comentario XML de 8 KiB se rechaza como `UNSAFE_SVG`. |
| **SEC-05** | **Media** | `src/transports/http.ts:100-123, 210` | `PDF_MCP_ALLOWED_HOSTS` no pasa por `src/config.ts` y se parsea por petición; `hostAllowed()` hace `raw.slice(1, raw.indexOf(']'))` (frágil ante `[` sin `]`) y diverge del manejo IPv6 con corchetes de `@modelcontextprotocol/node` (`hostHeaderValidation`). | Posible comportamiento inconsistente con IPv6 literal (`[::1]`) y acoplamiento innecesario a `process.env`. |
| **SEC-06** | **Media** | `src/transports/http.ts:107-117` | `authorized()` exige prefijo exacto `'Bearer '` (case-sensitive) y compara longitudes antes de `timingSafeEqual`. | No sigue tolerancia de esquema HTTP (RFC 9110) y expone longitud del token vía *timing side-channel*. |
| **SEC-07** | **Media** | `src/transports/http.ts:125-138, 254-260` | `readJsonBody()` no valida `Content-Length` previo antes de leer chunks hasta 16 MiB, no existe rate limiting por IP/sesión y `shutdown()` no espera cierre de sesiones ni cierra conexiones keep-alive (`closeAllConnections()`). | Exposición a abuso de memoria/conexiones y reinicios lentos bajo Docker/Dockploy. |

### 2.2 Motor de Renderizado, Layout y Geometría (Alto / Medio)

| ID | Severidad | Archivo y referencia | Hallazgo verificado | Impacto |
|---|---|---|---|---|
| **ENG-01** | **Alta; corregido** | `src/engine/codeMetrics.ts:78`<br>`src/engine/render.tsx:350-357, 380-387` | El wrapper eliminaba espacios en cada corte, desalineando offsets de resaltado y quitando caracteres del texto fuente. Ahora cada segmento conserva exactamente su porción, incluido el espacio de quiebre. | La prueba comprueba `segments.join('') === line` para líneas envueltas. |
| **ENG-02** | **Alta; corregido** | `src/engine/flowchartLayout.ts:267, 357, 403-416`<br>`src/engine/render.tsx:498` | Las rutas `loop` horizontales bajaban por debajo de la altura calculada antes de rutear aristas. La altura final ahora incluye puntos y etiquetas enrutados. | Prueba geométrica confirma que las rutas y etiquetas de retorno quedan dentro del `viewBox`. |
| **ENG-03** | **Media; parcialmente mitigado** | `src/engine/flowchartLayout.ts:311-355` | Múltiples aristas `loop` en modo vertical comparten el mismo `channelX`; aristas paralelas entre capas comparten el mismo `midY`; aristas que saltan >1 capa cruzan sobre cajas intermedias; no hay ordenamiento por baricentro dentro de cada capa. El layout ahora ajusta cajas al texto y cambia automáticamente a página apaisada cuando una fila de ramas excede el ancho imprimible vertical. | Se reduce el espacio vacío de las cajas y el riesgo de apretar ramas anchas en una página vertical; siguen pendientes colisiones/ruteo de diagramas complejos (>6 nodos o ciclos múltiples). |
| **ENG-04** | **Alta** | `src/engine/render.tsx:249-282, 742` | `ChartGraphic` en modo `horizontalBar` calcula `height = top + max(80, labels.length * 24) + bottom` (hasta `1002pt` para 40 etiquetas permitidas por `src/schemas/ast.ts:72`) dentro de `<View wrap={false}>` sin escalado máximo ni límite de alto respecto a `context.contentHeight` (~730pt en A4). | Un `horizontalBar` con 29–40 categorías supera el alto imprimible de la página y provoca recorte o fallo de paginación en `@react-pdf/renderer`. |
| **ENG-05** | **Media** | `src/engine/render.tsx:728, 288`<br>`src/engine/flowchartLayout.ts:404` | `SparklineGraphic` impone `Math.max(70, context.contentWidth - 22)` (desbordando tarjetas en `Grid` de 5–6 columnas donde el ancho interno útil es ~55pt). `Flowchart` (`Math.max(120, ...)`) y `Chart` (`Math.max(90, ...)`) presentan pisos similares. | Desbordamiento horizontal de SVG fuera de contenedores estrechos. |
| **ENG-06** | **Media** | `src/engine/render.tsx:219-248`<br>`src/engine/design.ts:138-142` | `chartPalette()` tiene solo 7 colores y `chartColor()` hace módulo (`index % 7`). `Chart` no muestra valores sobre barras/puntos ni títulos de ejes; en `pie`/`doughnut`, si `showLegend: false`, desaparecen los porcentajes. | Gráficos con >7 categorías repiten colores idénticos y carecen de anotaciones cuantitativas directas. |
| **ENG-07** | **Media** | `src/engine/render.tsx:668` | `Callout.icon` renderiza texto plano usando `theme.heading` (`Inter`/`Helvetica`), fuentes que carecen de glifos emoji de color. | Si el agente envía emojis como `⚠️` o `✅`, el PDF muestra cuadros vacíos (`.notdef`) en lugar de iconos limpios. |
| **ENG-08** | **Media; parcialmente corregido** | `src/schemas/ast.ts:57, 96`<br>`src/engine/render.tsx:675, 777-780`<br>`src/engine/markdownParser.ts:207-208` | `DataTable` e `InvoiceSummary` aplicaban `es-PE` por defecto y no heredaban el locale del documento. Ahora el locale por nodo es opcional y el renderer usa `settings.locale`. Las tablas GFM del compilador son columnas de texto, por lo que su `locale/currency` fijo no cambia su formato. | Prueba de PDF confirma fecha `en-US` y moneda para `settings.locale` sin repetir `locale` en cada nodo. |
| **ENG-09** | **Baja/Media** | `src/engine/markdownParser.ts:64-267`<br>`src/engine/inlineMarkup.ts:15-16` | `compileMarkdownToAst` ignora imágenes Markdown (`![]()`), tachado (`~~`), cierre exacto de cercas de código (`startsWith(fence)`) y fuerza `ordered: topOrdered` a sublistas mixtas. `splitInlineMarkup` no soporta formato anidado (`**[link](url)**`) ni URLs con paréntesis balanceados. | Pérdida de fidelidad al compilar Markdown real generado por LLMs. |
| **ENG-10** | **Media** | `src/engine/themeProvider.ts:85-91`<br>`assets/fonts/` | `JetBrainsMono` registra `Regular`, `Italic` y `Bold`, sin variante `BoldItalic`. | Tokens o textos que combinen `fontWeight: 700` + `fontStyle: 'italic'` en `JetBrainsMono` no tienen fuente nativa registrada. |

### 2.3 Validación, Inspección QA, Rendimiento y Ergonomía MCP (Alto / Medio)

| ID | Severidad | Archivo y referencia | Hallazgo verificado | Impacto |
|---|---|---|---|---|
| **QA-01** | **Alta** | `src/tools/inspectPdf.ts:175-248` | `inspectPdfDocument` suma todos los caracteres de la página sin separar `fixedHeader`/`fixedFooter`, usa un recorte fijo `56pt` para márgenes (`line 94`) y no inspecciona la lista de operadores gráficos/imagen de `pdfjs-dist` (`getOperatorList()`). | 1) Una página vacía con cabecera/pie fijos tiene `charCount > 0`, por lo que `EMPTY_PAGE` nunca se dispara en páginas intermedias. 2) Una página con solo un `Chart`, `Image` o `Flowchart` dispara falsos `EMPTY_PAGE` / `LOW_TEXT_OCCUPANCY`. |
| **QA-02** | **Media** | `src/engine/validate.ts:32-160`<br>`src/tools/generatePdf.ts:36`<br>`src/engine/codeExport.ts:35`<br>`src/engine/render.tsx:921` | `validateSemanticAst` no valida nodos expandidos desde `Markdown` (un bloque de código de >2,000 líneas dentro de `Markdown` puede evitar ese límite). Cuando hay `codeExport`, el Markdown se compila para recolectar código y de nuevo al expandir para renderizar; no se verificó que existan exactamente cinco recorridos redundantes. | Paridad de validación incompleta y compilación repetida de Markdown en el flujo con exportación de código. |
| **PERF-01** | **Alta** | `src/engine/render.tsx:1132-1162`<br>`src/tools/register.ts:32-44` | `@react-pdf/renderer`, `sharp`, `pdf-lib` y `pdfjs-dist` corren en el *event loop* principal sin timeout por renderizado (`PDF_MCP_RENDER_TIMEOUT_MS`). | En modo HTTP concurrente, un PDF pesado o patológico bloquea el thread principal, degrada `/healthz` y retiene slots del semáforo aunque el socket HTTP expire a los 30s. |
| **PERF-02** | **Media** | `src/engine/imageProcessor.ts:223-244` | `readImageSource()` descarga imágenes remotas o lee disco *antes* de consultar `imageCache`; las imágenes ráster de alta resolución (ej. 4000x3000 px) no se redimensionan al tamaño máximo razonable de impresión. | Redundancia de I/O de red/disco entre generaciones e inflación innecesaria del tamaño final del PDF. |
| **PERF-03** | **Media** | `src/engine/render.tsx:379-390` | Cada línea de `CodeBlock` crea un `<Svg>` individual para la canaleta vectorial (hasta 2,000 `<Svg>` por bloque). | Alto costo de memoria y tiempo de layout cuando hay múltiples bloques extensos. |
| **MCP-01** | **Media** | `src/transports/http.ts`<br>`README.md:16` | `stdio` negocia MCP `2026-07-28` con `serveStdio`, mientras HTTP sigue usando `NodeStreamableHTTPServerTransport` en modo `legacy` en lugar de `createMcpHandler` + `toNodeHandler` de `@modelcontextprotocol/server` v2.4.0. | Asimetría de capacidades/protocolo entre stdio y HTTP. |
| **MCP-02** | **Media** | `src/tools/register.ts:24-30, 69-93`<br>`src/engine/validate.ts:217-234` | Las 7 herramientas no declaran `outputSchema` ni devuelven `structuredContent`. Además, `list_pdf_components` con `includeSchema: true` devuelve el JSON Schema completo de los 27 componentes aunque se filtre por una sola categoría. | Consumo innecesario de tokens de contexto cuando el agente solo consulta un componente o categoría. |
| **DOC-01** | **Baja/Media** | `.env.example:31`<br>`docs/ARCHITECTURE.md:37, 44-54, 60`<br>`docs/technical-specification.md`<br>`src/utils/files.ts:175, 267`<br>`src/engine/codeHighlighter.tsx:150`<br>`src/tools/register.ts:205`<br>`src/engine/themeProvider.ts:135` | Deriva documental (`.env.example` dice no redistribuir fuentes cuando `assets/fonts/` sí incluye Inter y JetBrainsMono; `ARCHITECTURE.md` dice 12 filas de tabla vs 5 en `tableLayout.ts`, normalización solo a PNG, y lista 19 componentes en vez de 27; `technical-specification.md` describe la v1 de 5 tools). Existen 5 exports sin referencias en `src/` ni `tests/`. | Confusión para mantenedores y agentes que lean la documentación técnica. |
| **CI-01** | **Media** | `.github/workflows/ci.yml`<br>`package.json` | CI corre solo en `ubuntu-latest`, no ejecuta `npm run smoke` (`stdio`, `cwd`, `http`, `protocol`), no mide cobertura, no ejecuta lint/format (`eslint`/`prettier`), ni construye/prueba la imagen Docker; `sharp` usa caret `^0.35.5` mientras el resto de dependencias están fijadas. | Riesgo de regresiones en Windows/macOS, en transporte HTTP/Docker o por actualizaciones menores no controladas de `sharp`. |

---

## 3. Plan de Mejora Estructurado (Hoja de Ruta en 5 Fases)

Cada fase está diseñada como un conjunto acotado, verificable y reversible de cambios (*slices* incrementales).

---

### Fase 1 — Hardening Crítico de Producción, Contenedores y HTTP (P0)
**Objetivo:** Eliminar riesgos de seguridad, fugas de recursos y fallos en despliegues Docker/HTTP antes de agregar nuevas capacidades.

1. **[Aplicado] Empaquetado completo para Docker y recursos autónomos (`SEC-01`)**
   - **Acción:** Copiar `docs/LLM-AGENT-GUIDE.md` y `examples/*.json` en `Dockerfile` (etapa `runtime`) y ajustar `.dockerignore` para permitir los JSON de ejemplo necesarios en tiempo de ejecución (o compilar/importar los recursos como activos dentro de `src/resources/`).
   - **Verificación:** Prueba automatizada de build Docker + consulta HTTP a `resources/list` y `resources/read` sobre los 3 URIs `pdf://*` sin errores `ENOENT`.

2. **[Diferido: no reproducido] Aislamiento de `MCP roots` por transporte (`SEC-02`)**
   - **Acción:** No añadir un flag/configuración todavía. En el smoke HTTP actual, el cliente anuncia `roots` pero el servidor no envía `roots/list`; conservar la prueba que detectaría si el workspace empezara a aceptar una raíz remota.
   - **Verificación:** Smoke actual con cliente HTTP anunciando roots registra cero solicitudes `roots/list`; no aplicar la acción hasta que una implementación/protocolo de transporte que sí las solicite permita reproducir el caso.

3. **[Parcial: limpieza preventiva de sesión aplicada] Consolidación del transporte HTTP (`SEC-03`, `SEC-05`, `SEC-06`, `SEC-07`, `MCP-01`)**
   - **Acción:**
     - Centralizar `PDF_MCP_ALLOWED_HOSTS` (normalizado) y `PDF_MCP_HTTP_PATH` (garantizando `/` inicial) en `src/config.ts`, con validación estricta al arranque (sin fallbacks silenciosos ante valores inválidos).
     - Evaluar utilidades oficiales de `@modelcontextprotocol/node` (`hostHeaderValidation`, `originValidation`). No asumir que existe `createMcpHandler`: el paquete instalado documenta `toNodeHandler` como adaptador de un handler web ya creado; verificar exports/API antes de diseñar una migración.
     - Si se mantiene gestión de sesiones stateful personalizada, garantizar limpieza de `mcpServer.close()` / `transport.close()` en `finally` cuando una inicialización falle o sea rechazada.
     - Validar `Content-Length` antes de leer el body, aplicar *rate limiting* ligero por IP/sesión configurable, comparar tokens Bearer mediante hash SHA-256 + `timingSafeEqual` (aceptando `Bearer` case-insensitive), y ejecutar *graceful shutdown* completo (`server.closeAllConnections()`, cierre de sesiones y espera controlada de renders en curso).
     - Añadir endpoint `/readyz` diferenciado de `/healthz` (verificando fuentes registradas y escritura en `outputDir`).
   - **Verificación:** Nueva suite `tests/http-security.test.ts` cubriendo: `POST` malformados sin fuga de sesiones, `Host` IPv6 `[::1]`, `Origin` permitido/rechazado, bearer case-insensitive, límite de body 413, TTL de sesión y cierre limpio.

4. **[Aplicado] Cierre del bypass de validación SVG (`SEC-04`)**
   - **Acción:** Consultar `sharp(raw).metadata()` y, si detecta SVG (o el encabezado lo identifica aunque el SVG sea inválido), filtrar el payload completo antes de rasterizar. La tolerancia a espacios en Base64 queda pendiente de un caso de uso/prueba concreta.
   - **Verificación:** Test en `tests/security.test.ts` con un SVG precedido por 8 KB de comentarios XML y un `<script>` o `<image href="file:///etc/passwd">`.

---

### Fase 2 — Corrección de Bugs de Renderizado, Geometría y Validación (P0/P1)
**Objetivo:** Garantizar determinismo visual y fidelidad tipográfica/geométrica en todos los componentes existentes.

1. **[Aplicado] Corregir alineación de syntax highlighting en `CodeBlock` envueltos (`ENG-01`)**
   - **Acción:** Hacer que `wrapCodeLine()` en `src/engine/codeMetrics.ts` devuelva `{ text, startOffset, length }` (o preserve los índices reales sobre la línea fuente antes de recortar espacios en el punto de quiebre) y que `codeBlockLayout()` en `src/engine/render.tsx` pase esos offsets exactos a `sliceHighlightSpans()`.
   - **Verificación:** Test unitario en `tests/codeblock.test.ts` comprobando que una línea larga con palabras clave y comentarios al final mantiene colores exactos y no pierde ningún carácter tras múltiples quiebres por espacio.

2. **[Parcial: bounding height, cajas al contenido y orientación automática aplicados] Corregir `Flowchart` y mejorar ruteo ortogonal (`ENG-02`, `ENG-03`)**
   - **Acción:**
     - En `src/engine/flowchartLayout.ts`, recalcular la altura *después* de `routeEdges()` para incluir canales `loop` inferiores y sus etiquetas dentro del `viewBox` (aplicado). Recalcular ancho y añadir *lanes*/ordenamiento quedan pendientes hasta tener casos geométricos que los reproduzcan.
     - Ajustar los anchos de nodos a sus etiquetas/descripciones respetando el padding interno y los márgenes extra de formas inclinadas/rombos; mantener diagramas ramificados en portrait mientras quepan y aislar en landscape aquellos cuya fila de ramas supere el ancho imprimible portrait (aplicado).
     - Asignar *lanes* escalonados a múltiples aristas `loop` y múltiples aristas entre capas (`midY` / `midX` con desplazamiento incremental) para evitar colisiones de líneas y etiquetas.
     - Añadir ordenamiento básico por baricentro dentro de cada capa para reducir cruces de aristas y ruteo lateral cuando una arista salta capas intermedias.
   - **Verificación:** Tests geométricos en `tests/ast.test.ts` validando que todos los puntos `edge.points` y `labelY` estén dentro de `[0..layout.width, 0..layout.height]` en dirección vertical y horizontal.

3. **Proteger `Chart` y contenedores estrechos contra desbordamiento (`ENG-04`, `ENG-05`, `ENG-06`)**
   - **Acción:**
     - En `ChartGraphic` (`horizontalBar`), ajustar dinámicamente `rowGap` / `fontSize` o dividir/escalar contra `context.contentHeight` (o emitir advertencia / permitir paginación segura cuando supere 24 barras) para nunca exceder una página dentro de `<View wrap={false}>`.
     - Cambiar los pisos fijos (`Math.max(70, ...)` en `SparklineGraphic`, `Math.max(90, ...)` en `Chart`, `Math.max(120, ...)` en `Flowchart`) para respetar `Math.max(24, availableInnerWidth)` evitando desbordamientos en `Grid` de 4–6 columnas.
     - Extender `chartPalette()` con generación armónica de colores más allá de 7 series/rebanadas para que gráficos circulares o barras de 10–40 categorías no repitan colores idénticos.
   - **Verificación:** Tests en `tests/layout-fixes.test.ts` renderizando `horizontalBar` con 35 etiquetas y `MetricCard` con `sparkline` en `Grid` de 6 columnas.

4. **[Parcial: herencia de locale y cierre de fences aplicados] Herencia de `locale` y mejoras en `Markdown` / `inlineMarkup` (`ENG-08`, `ENG-09`, `ENG-10`)**
   - **Acción:**
     - Permitir que `DataTable.locale`, `DataTable.currency` e `InvoiceSummary.locale` sean opcionales en el esquema de entrada y hereden `settings.locale` (con respaldo `'es-PE'` / `'PEN'`) al renderizar.
     - En `src/engine/markdownParser.ts`: corregir el cierre de cercas para exigir solo el delimitador y espacios (aplicado). Las tablas GFM actuales son texto plano, por lo que su locale/currency fijo no provoca formateo incorrecto; imágenes, tachado y listas mixtas siguen pendientes.
     - En `src/engine/inlineMarkup.ts`: soportar enlaces con paréntesis balanceados (URLs tipo Wikipedia), escapes básicos (`\*`, `\_`) y composición básica de énfasis + enlace (`**[texto](url)**`).
     - En `src/engine/themeProvider.ts`: documentar/gestionar la ausencia de `JetBrainsMono-BoldItalic.ttf` (o incluirla si la licencia OFL lo permite y cabe en presupuesto, o evitar combinaciones bold+italic simultáneas en `mono`).
   - **Verificación:** Tests en `tests/layout-fixes.test.ts` y `tests/document-structure.test.ts`.

5. **Iconos vectoriales en `Callout` (`ENG-07`)**
   - **Acción:** Dibujar iconos SVG nativos por defecto para `info`, `warning`, `success`, `danger` (consistente con `Timeline` y `BulletList` check) en lugar de depender de emojis Unicode no soportados por `Inter`/`Helvetica`.

---

### Fase 3 — Optimización de Rendimiento, Caché y Aislamiento de Procesamiento (P1)
**Objetivo:** Reducir latencia de generación, uso de memoria/disco y proteger la disponibilidad bajo carga concurrente.

1. **Unificación del pipeline AST (Single-Pass Expansion & Validation) (`QA-02`)**
   - **Acción:** Crear un único módulo normalizador/visitador del AST que expanda nodos `Markdown` una sola vez, ejecute la validación semántica completa *también* sobre los nodos compilados desde Markdown (código, imágenes, encabezados consecutivos, tablas), y extraiga simultáneamente inventario de imágenes, QRs, `CodeBlock`s y el `outline` de secciones.
   - **Beneficio:** Elimina 4 recorridos redundantes del árbol y la doble compilación de Markdown en `generatePdf`.

2. **Optimización de imágenes y caché pre-fetch (`PERF-02`)**
   - **Acción:**
     - Añadir una caché ligera de resolución por clave de origen: `(mtimeMs, size)` para activos locales en `PDF_MCP_ASSET_DIR` y caché acotada con TTL/`ETag` opcional para URLs HTTPS (evitando descargas repetidas cuando un agente regenera un informe 3 veces tras `inspect_pdf`).
     - Añadir downscaling inteligente opcional (ej. tope máximo de `2400px` en el lado mayor o proporcional a `width` de página a 300 DPI) antes de embeber fotos gigantes en el PDF.

3. **Optimización de `CodeBlock` extenso (`PERF-03`)**
   - **Acción:** Medir el costo de renderizar 1,000–2,000 líneas con `<Svg>` por línea; optimizar reutilizando geometría memoizada o renderizando la canaleta como un bloque SVG consolidado por página/fragmento, reduciendo drásticamente nodos React-PDF.

4. **Aislamiento de renderizado en `worker_threads` y timeout duro (`PERF-01`)**
   - **Acción:**
     - Agregar `PDF_MCP_RENDER_TIMEOUT_MS` (ej. default `45000`) en `src/config.ts`.
     - Desacoplar `renderPdf` hacia un pool acotado de *Worker Threads* (configurable vía `PDF_MCP_USE_WORKERS` o activo en transporte HTTP) con terminación forzada si supera el timeout. Así `/healthz`, `/readyz` y otras sesiones HTTP jamás quedan congeladas durante renders pesados.

---

### Fase 4 — QA Inteligente (`inspect_pdf` v2), Ergonomía MCP para Agentes y Nuevas Capacidades PDF (P1/P2)
**Objetivo:** Dar a los agentes de IA ojos reales sobre el resultado final y capacidades documentales completas de nivel empresarial.

1. **Evolución de `inspect_pdf` hacia diagnóstico multimodal y de operadores (`QA-01`)**
   - **Acción:**
     - Consultar `page.getOperatorList()` en `pdfjs-dist` para contabilizar operadores vectoriales (`paintPath`/curvas) e imágenes (`paintImageXObject`) por página. Así `EMPTY_PAGE` y `LOW_TEXT_OCCUPANCY` distinguirán páginas genuinamente vacías de páginas con gráficos, diagramas `Flowchart` o imágenes.
     - Detectar elementos repetidos en banda superior/inferior (cabecera/pie) para calcular `bodyCharCount` separado de los encabezados/pies fijos, asegurando que una página en blanco con header/footer sí dispare `EMPTY_PAGE` en cualquier posición del documento.
     - Aprovechar `@napi-rs/canvas` (ya presente en `node_modules` vía `pdfjs-dist`) para ofrecer un parámetro opcional `renderPages?: number[]` (y `previewScale?: number`) que devuelva miniaturas PNG directamente como `ImageContent` MCP para que agentes multimodales verifiquen alineación y estética visualmente.
     - Detectar desbordamientos horizontales (items de texto con `x + width > pageWidth - marginRight + tolerance`) y reportar `TEXT_OVERFLOW_RIGHT`.

2. **Ergonomía avanzada del protocolo MCP (`MCP-02`)**
   - **Acción:**
     - Definir `outputSchema` en las herramientas MCP y devolver `structuredContent` junto al payload JSON en texto.
     - Añadir parámetro `component?: string` en `list_pdf_components` (ej. `list_pdf_components({ component: "DataTable", includeSchema: true })`) que devuelva únicamente el sub-esquema JSON Schema del componente solicitado en lugar de todo el árbol de 27 componentes (reducción >80% de tokens de esquema).

3. **Capacidades documentales profesionales de alto impacto**
   - **`TableOfContents` con números de página reales y líneas guía:** Implementar resolución en dos pasadas cuando el AST contenga `TableOfContents`: la pasada 1 ubica la página exacta de cada destino/marcador `#sec-*` mediante `pdf-lib`/`pdfjs-dist` y la pasada 2 renderiza el índice con alineación derecha y número de página exacto (con opción de excluir portada del conteo o formateo romano).
   - **Cabeceras y pies estructurados (`left` / `center` / `right`) y `skipCover` vs `skipFirstContentPage`.**
   - **Gráficos mejorados:** etiquetas de datos opcionales (`showValues`), etiquetas de ejes (`xAxisLabel`, `yAxisLabel`), variantes `stackedBar` y `area`, y formato de valores (`currency`, `percent`, `compact`).
   - **Tablas mejoradas:** cálculo heurístico de anchos de columna según contenido cuando se omite `width`, corte seguro de identificadores largos sin espacios (URLs/UUIDs/SKUs) para evitar invasión de columnas adyacentes, y resaltado condicional de filas.
   - **Nuevas herramientas de post-procesamiento en `pdf-lib` (y cifrado opcional):**
     - `split_pdf` / `extract_pages`: extraer rangos de páginas o dividir documentos.
     - `merge_pdfs` mejorado: selección de rangos de página por archivo de entrada, fusión de marcadores (*outlines*) y definición de metadatos finales.
     - `stamp_pdf`: aplicar marca de agua o paginación sobre PDFs existentes o combinados.
     - `protect_pdf` (evaluar integración segura de `qpdf` vía stdin `@-` como contemplaba originalmente `odd/tasks/pro-agent-pdf-suite.md`, verificando binario opcional en `Dockerfile` y degradación explícita en `get_pdf_server_info` si `qpdf` no está instalado en el host).

---

### Fase 5 — Calidad Continua, Observabilidad, Documentación y CI/CD (P1/P2)
**Objetivo:** Llevar la mantenibilidad, observabilidad y garantía de calidad al estándar de ingeniería profesional.

1. **Observabilidad estructurada y métricas operativas**
   - **Acción:** Reemplazar `console.error(...)` ad-hoc por un logger JSON estructurado a `stderr` (`PDF_MCP_LOG_LEVEL=info|debug|warn|error` y formato `pretty|json`) incluyendo `requestId`, `sessionId`, `tool`, `durationMs`, `pages`, `bytes`, `cacheHits`, sin filtrar rutas sensibles o tokens en logs.

2. **Limpieza de código y sincronización documental (`DOC-01`)**
   - **Acción:**
     - Auditar y eliminar o integrar los 5 exports no utilizados (`createTempPath`, `assertWithinAllowed`, `renderHighlightedLine`, `getCatalogPayload`, `describeRegisteredFonts`).
     - Actualizar `.env.example` (línea 31 respecto a fuentes OFL incluidas), `docs/ARCHITECTURE.md` (umbral de tabla de 5 filas, preservación JPEG, catálogo completo de 27 componentes, `inspect_pdf` y `Resources/Prompts`), y marcar o actualizar `docs/technical-specification.md` como documento histórico vs arquitectura actual v2.
     - Fijar versión exacta de `sharp` en `package.json` (quitar `^` para builds deterministas).

3. **Pipeline de calidad y CI multiplataforma (`CI-01`)**
   - **Acción:**
     - Incorporar ESLint (`typescript-eslint`) + Prettier + scripts `lint` y `format:check` en `package.json`.
     - Añadir cobertura automatizada (`node --test --experimental-test-coverage` / `c8`) con umbral mínimo configurable.
     - Ampliar `.github/workflows/ci.yml`:
       - Matriz OS: `ubuntu-latest`, `windows-latest`, `macos-latest`.
       - Pasos: `lint`, `typecheck`, `test` (con cobertura), `build`, `smoke` (`stdio`, `cwd`, `http`, `protocol`) y job separado de build Docker + verificación de `/healthz` + lectura de MCP Resources dentro del contenedor.

---

## 4. Priorización Sugerida de Ejecución

| Prioridad | Bloque | Esfuerzo estimado | Riesgo de regresión | Impacto en calidad profesional |
|---|---|---|---|---|
| **1 (Inmediato)** | **Fase 1** (Docker Resources, `MCP roots` en HTTP, HTTP session leak/host validation, bypass SVG) | Bajo–Medio | Bajo | Crítico (cierra fallos reales de seguridad y contenedor) |
| **2 (Corto plazo)** | **Fase 2** (`CodeBlock` wrap/highlight, `Flowchart` viewBox/rutas, `Chart` overflow, `locale`, SVG icons en `Callout`) | Medio | Medio | Muy Alto (elimina bugs visibles en PDFs reales) |
| **3 (Corto/Mediano)** | **Fase 5** (CI multiplataforma + `smoke`, ESLint, limpieza de dead code y docs) + **Fase 3.1–3.2** (AST single-pass + caché imágenes) | Bajo–Medio | Bajo | Alto (blindaje contra regresiones y ahorro de CPU/I/O) |
| **4 (Mediano)** | **Fase 4.1–4.2** (`inspect_pdf` con operadores gráficos + preview PNG opcional, `outputSchema`, TOC con páginas reales) | Medio–Alto | Medio | Muy Alto (diferenciador clave para agentes de IA) |
| **5 (Mediano/Largo)** | **Fase 3.4** (`worker_threads` + timeout) + **Fase 4.3** (`split_pdf`, `stamp_pdf`, `protect_pdf` con `qpdf`) + mejoras de `Chart`/`DataTable` | Alto | Medio | Alto (escalabilidad HTTP y suite PDF completa) |

---

## 5. Criterios de Aceptación Globales para el Siguiente Hito
Para considerar completada la evolución a nivel profesional tras aprobar las fases seleccionadas:
1. `npm run lint`, `npm run typecheck`, `npm test`, `npm run build` y `npm run smoke` en verde sobre Linux, Windows y macOS.
2. Imagen Docker construida y verificada en ejecución real: `/healthz`, `/readyz`, autenticación Bearer, generación PDF y lectura exitosa de los 3 MCP Resources (`pdf://*`).
3. Cero falsos positivos en `inspect_pdf` sobre páginas con gráficos/diagramas y detección real de páginas con cuerpo vacío aunque tengan encabezado/pie fijo.
4. Ningún truncamiento ni desfase de color en `CodeBlock` con ajuste de línea, ni recorte de aristas en `Flowchart` horizontal.
5. Documentación (`README.md`, `docs/*`, `.env.example`) 100% alineada con el comportamiento real del código.
