# MCP PDF Server

Servidor MCP empresarial para crear, validar e inspeccionar documentos PDF a partir de un AST JSON declarativo. Está orientado a agentes de IA que generan informes ejecutivos, reportes técnicos, documentos financieros y propuestas sin emitir HTML/CSS ni ejecutar código arbitrario.

## Qué incluye

- **7 herramientas MCP con anotaciones (`readOnlyHint`), Resources y Prompts para agentes de IA:** `get_pdf_server_info`, `list_pdf_components`, `validate_pdf_ast`, `generate_pdf`, `inspect_pdf`, `list_pdfs` y `merge_pdfs`, además de recursos `pdf://guide/workflow`, `pdf://examples/*` y prompts `executive-report`, `technical-spec`, `commercial-proposal` e `invoice`.
- **Multiplataforma (Windows, macOS y Linux):** normalización de separadores (`/` y `\`), expansión de `~`, resolución canónica de symlinks (`/tmp` → `/private/tmp` en macOS, rutas 8.3 en Windows), escritura atómica con fallback para sistemas de archivos sin hard links, flags CLI multiplataforma (`--transport=http`, `--output-dir`, `--allow-dir`, `--allow-any-path`).
- **Localización flexible en el proyecto activo:** soporta la capacidad **`roots` del protocolo MCP** (`roots/list` y `notifications/roots/list_changed`) además de `process.cwd()`, permitiendo guardar PDFs en cualquier carpeta del proyecto donde se esté usando el MCP (`outputDir: "."`, `"reports/2026"`, rutas absolutas dentro del proyecto o directorios adicionales en `PDF_MCP_ALLOWED_DIRS`).
- **Motor basado en React PDF:** `@react-pdf/renderer` con salida vectorial, paginación, sistema de tokens de diseño (`src/engine/design.ts`) y tipografía editorial con **Inter** (400/600/700 + cursivas) y **JetBrains Mono** (con ligaduras desactivadas para copia literal de código) activadas por defecto.
- **AST estricto:** Zod 4 (strict objects), límites de tamaño, tipos y validaciones de contenido; esquema JSON Schema generado desde el propio contrato; no existe `eval`, scripting, HTML o CSS arbitrario.
- **27 componentes de dominio y compilador Markdown determinista:** `CoverPage`, `TableOfContents` (con marcadores outline PDF), `Section` multi-orientación (`portrait`/`landscape`), `Markdown`, `Grid` con `weights`, `DocumentHeader`, `SectionTitle` jerárquico (`1.1.1`), `Text` con enlaces e inline markup, `Callout`, `Quote`, `Badge`, `Timeline`, `BulletList` anidado/checklists vectoriales, `DataTable` con badges/booleanos y `footerRow`, `MetricCard` con `sparkline`, `Chart` (`bar`, `horizontalBar`, `line`, `pie`, `doughnut`), `Flowchart`, `CodeBlock` en 24 lenguajes, `Image` (preservación JPEG + caché SHA-256), `QRCode`, `SignatureBlock` e `InvoiceSummary`.
- **Temas predefinidos y combinación tipográfica:** `corporate_blue`, `modern_minimal`, `executive_dark`, `financial_classic` y `technical_docs`, con soporte opcional para `theme.headingFontFamily`, contraste legible WCAG AA para texto secundario y paletas de gráficos/callouts/diagramas derivadas dinámicamente del tema.
- **Composición PDF:** listado y unión de documentos con `pdf-lib`.
- **Activos:** conversión PNG/JPEG/WebP/SVG a PNG, timeout, límite de bytes, bloqueo de IP privadas y placeholder cuando una imagen falla.
- **Transporte:** stdio para clientes locales y Streamable HTTP con sesiones para despliegues remotos. En producción, un proxy como Dockploy/Nginx termina TLS y reenvía al servidor por su red privada; el endpoint público sigue siendo HTTPS. El binding remoto requiere bearer token. Por stdio, `serveStdio` negocia la revisión **2026-07-28** (`server/discover`) y mantiene el handshake `initialize` para clientes anteriores. Streamable HTTP conserva por ahora el comportamiento de sesión de la era `legacy`; no se habilita el antiguo SSE de compatibilidad.
- **Contenedores:** Docker y Podman mediante Dockerfile/Compose.

## Requisitos

- Node.js **20.9+** (se recomienda Node 22 LTS).
- npm 10+.

### Instalación local

```bash
unzip mcp-pdf-server.zip
cd mcp-pdf-server
cp .env.example .env
npm install
npm run build
npm test
npm start
```

El proceso carga automáticamente las variables desde `.env` (sin sobrescribir variables ya definidas por el entorno). `npm start` inicia el transporte stdio y mantiene `stdout` reservado para JSON-RPC. Los logs van a `stderr`.

## Transporte HTTP remoto

El transporte remoto usa MCP Streamable HTTP con sesiones. El servidor escucha por HTTP y debe exponerse detrás de un proxy TLS (Dockploy, Nginx, Traefik o Caddy), que administra el certificado y publica el endpoint HTTPS. Cualquier binding fuera de loopback requiere bearer token; no expongas directamente el puerto HTTP a Internet.

```bash
cp .env.example .env
```

Configura en `.env` al menos:

```dotenv
PDF_MCP_TRANSPORT=http
PDF_MCP_HOST=0.0.0.0
PDF_MCP_PORT=3333
PDF_MCP_HTTP_PATH=/mcp
PDF_MCP_AUTH_TOKEN=REEMPLAZAR_POR_UN_TOKEN_ALEATORIO_LARGO
PDF_MCP_ALLOWED_HOSTS=localhost,127.0.0.1,::1,pdf-mcp.midominio.local
PDF_MCP_ALLOWED_ORIGINS=https://mi-cliente.midominio.local
```

Inicia el servidor HTTP:

```bash
npm run build
npm run start:http
```

Endpoint MCP interno: `http://127.0.0.1:3333/mcp`
Health check interno: `http://127.0.0.1:3333/healthz`

Los clientes remotos se conectan por HTTPS al proxy; el proxy reenvía MCP al endpoint interno HTTP. Autenticación: `Authorization: Bearer <PDF_MCP_AUTH_TOKEN>`. Mantén `PDF_MCP_ALLOWED_HOSTS` y `PDF_MCP_ALLOWED_ORIGINS` en allowlists exactas.

### Despliegue en Dockploy con Let's Encrypt

Cuando Dockploy administra el dominio y emite el certificado de Let's Encrypt, deja que Dockploy termine TLS y reenvíe las solicitudes por su red privada al puerto interno `3333` del contenedor. En el contenedor configura `PDF_MCP_TRANSPORT=http`, `PDF_MCP_HOST=0.0.0.0`, `PDF_MCP_PORT=3333`, un `PDF_MCP_AUTH_TOKEN` largo y `PDF_MCP_ALLOWED_HOSTS` con el dominio MCP exacto. El certificado vive en Dockploy, no en la aplicación.

El cliente remoto se conecta al endpoint público `https://tu-dominio/mcp`; el health check interno es `http://<contenedor>:3333/healthz`. No hace falta publicar el puerto del contenedor directamente a Internet. Para clientes web añade su origen HTTPS exacto a `PDF_MCP_ALLOWED_ORIGINS`; clientes MCP de escritorio/CLI normalmente no envían `Origin`.

## Docker / Podman

El contenedor incluye Node 22, carga `env_file: .env` y ejecuta con el usuario no privilegiado `node`. Por defecto el puerto se publica solo en loopback del host.

```bash
cp .env.example .env
# Edita .env y define PDF_MCP_AUTH_TOKEN

docker compose up -d --build
# o
podman compose up -d --build
```

Comprueba:

```bash
curl http://127.0.0.1:3333/healthz
```

Para que otro contenedor de la misma red se conecte, usa el DNS del servicio `mcp-pdf:3333` y configura el nombre que llegue en `Host` dentro de `PDF_MCP_ALLOWED_HOSTS`. El servicio Compose publicado al host queda ligado a `127.0.0.1` deliberadamente; usa un reverse proxy o una red privada para conexiones remotas.

## Conectar desde clientes MCP

### OpenCode (configuración local del proyecto)

Si solo vas a usar este MCP en este proyecto, decláralo únicamente en el `opencode.json` del repositorio y **no lo añadas a la configuración global**.

Construye el servidor una vez (no hace falta `npm link` ni instalar el comando globalmente):

```bash
npm install
npm run build
```

En el `opencode.json` del proyecto, apunta al build con una ruta relativa. OpenCode inicia el proceso con el workspace como directorio de trabajo, así que abre el proyecto desde la raíz del repositorio (si abres una subcarpeta, `dist/index.js` no se resolverá):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "pdf": {
        "type": "local",
        "command": ["node", "dist/index.js", "--stdio"],
        "cwd": ".",
        "protocol": "2026-07-28"
      }
    }
  }
}
```

`protocol: "2026-07-28"` exige la revisión moderna: el cliente negocia con `server/discover` y no ejecuta el `initialize` clásico. Si prefieres tolerancia (negociar 2026 cuando esté disponible y caer a `legacy` si no), usa `protocol: "auto"`. El transporte stdio usa `serveStdio`, que fija la era de cada conexión, así que clientes antiguos siguen funcionando con el handshake `initialize`. No existe un campo `version` para servidores MCP locales: la versión efectiva es la del `package.json` y el `dist/` al que apunta `command`.

Si además quieres usarlo desde otros proyectos, la alternativa opcional es declararlo en `~/.config/opencode/opencode.json` con una ruta absoluta al `dist/index.js` de esta instalación:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "pdf": {
        "type": "local",
        "command": ["node", "C:\\ruta\\a\\mcp-pdf-server\\dist\\index.js", "--stdio"],
        "protocol": "2026-07-28"
      }
    }
  }
}
```

Comprueba el estado con `opencode mcp list` (debe mostrar `✓ pdf connected`). El antiguo comando `["cmd", "/c", "mcp-pdf-server"]` solo funciona si hiciste `npm link`; si el comando no está en `PATH`, OpenCode falla con `"mcp-pdf-server" no se reconoce como un comando`.

Cómo se resuelven las rutas desde cualquier proyecto (Windows, macOS y Linux):

- **Detección automática del proyecto activo (`MCP roots` + `cwd`):** si el cliente MCP anuncia `roots` (`roots/list`), el servidor toma esa carpeta como raíz del proyecto aunque el proceso se haya lanzado desde otra ubicación global; si el cliente no envía `roots`, usa `process.cwd()`.
- **Guardar en cualquier carpeta del proyecto:**
  - Sin `outputDir`: los PDFs se guardan por defecto en **`<proyecto>/output`**.
  - `outputDir: "."`: guarda directamente en la **raíz del proyecto**.
  - `outputDir: "reports/2026"` (o cualquier ruta relativa con `/` o `\`): crea y usa esa subcarpeta dentro del proyecto.
  - `outputDir` absoluto: permitido siempre que esté dentro del proyecto o de las carpetas autorizadas.
- **Carpetas adicionales fuera del proyecto:** define `PDF_MCP_ALLOWED_DIRS` (admite `;` y `:` como separador en Windows, macOS y Linux, además de `~`) o pasa `--allow-dir=/ruta` al comando. En entornos locales de confianza puedes habilitar `PDF_MCP_ALLOW_ANY_PATH=true` (o `--allow-any-path`) para permitir cualquier ruta del sistema.
- **Centralizar la salida por defecto:** define `PDF_MCP_OUTPUT_DIR` (o `--output-dir=...`) con una ruta relativa al proyecto o absoluta.
- `.env`, `assets/` y `assets/fonts/` se leen **de la instalación del servidor**, no del proyecto que lo invoca. El `.env` del proyecto cliente se ignora a propósito para no mezclar secretos ajenos (`DOTENV_CONFIG_PATH` permite indicar otro archivo).
- Si prefieres no copiar nada, declara este servidor una sola vez en la configuración global `~/.config/opencode/opencode.json`.

### Cliente stdio genérico (Claude Desktop, Cursor, VS Code, OpenCode, etc.)

Configura el comando y, opcionalmente, las rutas que quieras sobrescribir:

```json
{
  "mcpServers": {
    "pdf": {
      "command": "node",
      "args": ["/ruta/absoluta/mcp-pdf-server/dist/index.js"],
      "env": {
        "PDF_MCP_TRANSPORT": "stdio",
        "PDF_MCP_OUTPUT_DIR": "/ruta/donde/quieras/los/pdfs",
        "PDF_MCP_ASSET_DIR": "/ruta/absoluta/mcp-pdf-server/assets"
      }
    }
  }
}
```

Ejemplo también disponible en `examples/mcp-client-config.json`.

Este repositorio incluye `.vscode/mcp.json` para registrar el servidor stdio en la lista MCP del workspace de VS Code. Ejecuta `npm run build` y luego inicia el servidor desde el panel MCP de VS Code; si no aparece, recarga la ventana del workspace.

### Cliente HTTP

Conecta el cliente MCP compatible con Streamable HTTP a:

```text
https://pdf-mcp.midominio.local/mcp
```

Envía el bearer token configurado en `PDF_MCP_AUTH_TOKEN`.

## Flujo recomendado para un agente IA

1. Invoca `get_pdf_server_info` al inicio de la sesión para conocer la raíz del proyecto activo (`workspace.primaryRoot`), la carpeta de salida por defecto (`output.directory`), las carpetas permitidas (`output.allowedRoots`) y las fuentes instaladas.
2. Invoca `list_pdf_components` con la categoría necesaria (o `all`) para descubrir el catálogo y el esquema.
3. Construye un AST JSON con componentes estructurados. No generes HTML ni estilos arbitrarios.
4. Invoca `validate_pdf_ast` con el documento completo; revisa advertencias de contenido y contraste además de corregir errores.
5. Corrige todos los errores y considera las advertencias (p. ej. columnas ausentes o imágenes externas). La validación comprueba la sintaxis de las URLs, pero no realiza peticiones de red; la descarga se intenta durante la generación y cualquier fallo deja un placeholder.
6. Invoca `generate_pdf` indicando `outputDir` si el usuario pidió una carpeta específica del proyecto (por ejemplo `"."` o `"docs/informes"`), y conserva `path`, `relativePath`, `pages`, `bytes` y `warnings` de la respuesta.
7. Invoca `inspect_pdf` sobre el archivo generado. Revisa `layoutWarnings` y `layoutSuggestions` para detectar páginas vacías/escasas, grandes huecos y líneas apretadas; gráficos e imágenes pueden justificar espacio que no aparece en la capa de texto, así que confirma antes de cambiar el diseño. Repite la inspección tras regenerar.
8. Para localizar PDFs ya creados en el proyecto usa `list_pdfs`; para documentos compuestos usa `merge_pdfs` (que también acepta `outputDir`).

El agente debería tratar el PDF generado como un artefacto que debe verificarse: abrir/renderizar una muestra, revisar número de páginas, tablas, imágenes y márgenes antes de distribuirlo.

## Esquema del AST

Cada elemento es un objeto JSON con `type` y propiedades declaradas. Los contenedores reciben `children`. Ejemplo mínimo:

```json
{
  "filename": "reporte-demo",
  "settings": { "pageSize": "A4", "orientation": "portrait" },
  "theme": { "preset": "corporate_blue" },
  "metadata": { "title": "Reporte de ejemplo", "author": "Área de Datos" },
  "fixedHeader": { "text": "REPORTE INTERNO" },
  "fixedFooter": { "showPageNumbers": true },
  "content": [
    { "type": "DocumentHeader", "title": "Reporte comercial", "subtitle": "Período noviembre 2026" },
    { "type": "Grid", "columns": 2, "children": [
      { "type": "MetricCard", "label": "Venta neta", "value": "S/ 125,000", "trend": "+8%" },
      { "type": "MetricCard", "label": "Unidades", "value": 2450 }
    ] },
    { "type": "SectionTitle", "number": 1, "title": "Detalle" },
    { "type": "Text", "text": "El desempeño fue **positivo** durante el período." },
    { "type": "DataTable", "columns": [
      { "key": "sku", "label": "SKU" },
      { "key": "venta", "label": "Venta", "format": "currency", "align": "right" }
    ], "rows": [{ "sku": "SKU-001", "venta": 1200.5 }] }
  ]
}
```

Los ejemplos completos están en `examples/monthly-sales-report.json` y `examples/invoice-example.json`. Para recomendaciones sobre cómo instruir al agente, minimizar tokens y revisar el resultado, consulta `docs/LLM-AGENT-GUIDE.md`.

### Componentes y propiedades

| Categoría | Componente | Uso |
|---|---|---|
| Layout | `PageBreak`, `View`, `Grid` (`weights`), `Spacer`, `Divider`, `Section`, `CoverPage`, `TableOfContents`, `Flowchart` | Portadas, índices automáticos, secciones mixtas portrait/landscape, grillas proporcionales y diagramas de flujo |
| Tipografía | `DocumentHeader`, `SectionTitle` (numeración jerárquica `1.1.1` y bookmarks), `Text`, `Markdown`, `Callout`, `Quote`, `BulletList` (`check` y anidado), `Badge` | Jerarquía, prosa Markdown compacta, enlaces, citas, checklists vectoriales y chips de estado |
| Datos | `DataTable` (`badge`, `boolean`, `footerRow`), `KeyValueList`, `MetricCard` (`sparkline`), `Chart` (`bar`, `horizontalBar`, `line`, `pie`, `doughnut`), `Timeline`, `InvoiceSummary`, `SignatureBlock` | Tablas con fila de totales, KPIs con sparklines, gráficos horizontales/radiales, cronogramas, totales y firmas |
| Técnico | `CodeBlock` | 24 lenguajes (SQL, Python, JSON, JS/TS, Go, Rust, Java, C#, C++, HTML/CSS, Dockerfile, GraphQL, Bash, YAML, etc.) |
| Media | `Image`, `QRCode` | Imágenes validadas (preservación JPEG + caché LRU) y QR |

Cada `SectionTitle` admite `autoNumber: true` para numerar secuencialmente los títulos que no tengan un `number` explícito. Para descubrir las propiedades exactas consulta `list_pdf_components`; el JSON Schema generado se devuelve junto al catálogo.

## Imágenes y seguridad

- Las rutas locales son relativas a `PDF_MCP_ASSET_DIR`. No se permiten rutas absolutas ni `..`.
- Los `data:` URI aceptados son PNG/JPEG/WebP/SVG en Base64.
- Las imágenes remotas están deshabilitadas por defecto. Para habilitarlas define `PDF_MCP_ALLOW_REMOTE_IMAGES=true`.
- Las imágenes remotas solo admiten HTTPS y se comprueba DNS contra rangos privados/reservados, se fija la IP de descarga y se vuelven a comprobar las redirecciones.
- Timeout predeterminado: 5 segundos. Límite predeterminado: 8 MiB por imagen, 40 fuentes únicas y 40 MiB agregados por documento. Se usa `sharp` para rasterizar y normalizar a PNG.
- Si una imagen no se puede cargar, el PDF muestra `[Imagen no disponible]` y la generación continúa.
- El output y los PDFs de entrada de `merge_pdfs` están aislados en `PDF_MCP_OUTPUT_DIR`. El merge limita la entrada agregada a 250 MiB y 2500 páginas; el AST limita su tamaño y profundidad, y los QR únicos por documento a 100.
- La autenticación de HTTP no sustituye TLS ni una red privada. No publiques el puerto sin un proxy TLS y reglas de firewall.

## Paginación y fidelidad

- Las tarjetas KPI, callouts, firmas, imágenes y filas de tabla se mantienen indivisibles (`wrap=false`).
- `CodeBlock` ajusta la tipografía del bloque al ancho disponible y solo envuelve la línea cuando ya no puede reducirse; las líneas se mantienen juntas verticalmente. La numeración se dibuja como geometría vectorial, por lo que copiar el bloque desde el PDF nunca arrastra los números de línea. Para obtener el fuente literal (sin los cortes que impone el ancho de página) usa `settings.codeExport: "sidecar" | "embedded" | "both"`.
- Los `SectionTitle` usan `minPresenceAhead`, por lo que un título nunca queda huérfano al pie de página.
- Las tablas que caben en una página se mantienen indivisibles y dibujan su cabecera una sola vez. Solo las tablas que superan el alto de página usan cabecera `fixed`, que React-PDF repite en las páginas de continuación; en ese caso conviene ubicar tablas extensas al final de una sección o insertar un `PageBreak` al terminar la tabla si no deben aparecer en páginas posteriores. Las filas individuales no se parten entre páginas.
- La cabecera/pie general se repite en todas las páginas y admite paginación `Página n de N`.

## Fuentes y sistema de estilos

Se incluyen y activan por defecto dos familias libres bajo SIL Open Font License, con sus archivos de licencia en `assets/fonts`:

- **Inter** (`theme.fontFamily: "Inter"`, predeterminada) para cuerpo, subtítulos, tablas y encabezados (Regular 400, Italic 400, SemiBold 600, Bold 700, BoldItalic 700).
- **JetBrains Mono** para `CodeBlock` y `` `código inline` `` (Regular 400, Italic 400, Bold 700), con las ligaduras OpenType (`calt`, `liga`, `clig`, `dlig`, `rlig`) desactivadas para que operadores como `<=`, `<>`, `>=`, `!=` y `=>` se copien literalmente como ASCII.

Además:

- `theme.headingFontFamily` permite combinar una fuente distinta para títulos, encabezados de tabla y KPIs (por ejemplo, `Times-Roman` en títulos e `Inter` en cuerpo).
- `Text.weight` admite `"normal" | "semibold" | "bold"` (400, 600 y 700).
- Las familias `Helvetica`, `Times-Roman` y `Courier` siguen disponibles como base, y `Roboto` se activa automáticamente si se añaden sus `.ttf` en `assets/fonts`. Si la familia pedida no está instalada, la respuesta incluye un `warning` con el reemplazo aplicado. Para más detalles, consulta `assets/fonts/README.md`.

## Pruebas y desarrollo

```bash
npm install
npm run typecheck
npm test
npm run build
npm run smoke
npm start
```

`npm run smoke` ejecuta pruebas end-to-end contra `dist/`: `tests/e2e-smoke.mjs` (stdio: catálogo, validación, generación, unión, sandbox y saltos de página), `tests/cwd-smoke.mjs` (resolución de workspace) y `tests/http-smoke.mjs` (Streamable HTTP: health check, bearer token y generación).

Prueba MCP con:

```bash
npm run inspect
```

Los tests cubren validación de AST, propiedades no permitidas, reglas de seguridad de archivos, validación de datos de gráficos y catálogo de componentes.

## Límites conocidos / siguientes extensiones

- No se implementa conversión OCR, edición directa de texto existente ni firma digital criptográfica. `SignatureBlock` es un bloque de firma visual, no una firma digital con certificado.
- Los gráficos bar/line admiten hasta seis series (barras agrupadas y líneas superpuestas); pie/doughnut usan el primer dataset, ya que representan una sola distribución.
- El renderer no ejecuta scripts del modelo. La personalización visual se realiza mediante temas y propiedades validadas del AST.
- El servidor no hace llamadas a un LLM ni guarda prompts; la orquestación la realiza el cliente MCP/agente.
