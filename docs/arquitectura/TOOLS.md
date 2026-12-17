# Herramientas y Catálogo

JARVIS expone un catálogo cerrado (`src/core/tools/catalog/`, consultado a través de `src/core/tools/manifest.ts`) repartido en **6 rutas** (`EXECUTABLE_ROUTES`: `terminal`, `files_read`, `files_write`, `multimedia`, `web`, `agents`), combinando el servidor MCP por stdio `free_search` y proveedores nativos en proceso (`jarvis_terminal`, `jarvis_files_read`, `jarvis_files_write`, `jarvis_multimedia`, `jarvis_web`, `jarvis_agents` en `src/tools/`). Los grupos siguen `JARVIS_TOOLS_Y_GRUPOS_revisado.md`; el grupo `personal` (`email`, `calendar`) todavía no existe.

## 1. Catálogo vigente

| Ruta (D1) | Servidor | Herramientas visibles (D2) | Notas clave |
|---|---|---|---|
| `files_read` | `jarvis_files_read` (nativo) | `find_files`, `list_folder`, `search_content`, `read_file`, `recall_history` | `recall_history` consulta el historial de tareas (`core/history`, doc 06 §5) por `query`, `from`/`to` (`YYYY-MM-DD`) y `kind` (tipo de entidad); el índice lo inyecta la raíz de composición. | Solo lectura, sin confirmación. `path` acepta rutas absolutas y los alias `home`, `desktop`, `documents`, `downloads`, solos o con subruta (`desktop\Archivos`): el motor los expande a la ruta real al preparar la llamada (`expandPathAliases`), antes del Guard y del pre-chequeo. `find_files` y `search_content` recorren con el mismo `walkFolder`. `read_file` lee texto por líneas (`offset`, `limit`); PDF, Office e imágenes requieren un driver que aún no está conectado |
| `files_write` | `jarvis_files_write` (nativo) | `write_file`, `edit_file`, `convert_file`, `create_folder`, `copy_file`, `move_file`, `delete_file`, `archive_files` | Cada una declara en su entrada del catálogo (`effects`) su regla de nivel, su poscondición de disco y, si escribe en una ruta, su destino y su regla de peligro. `move_file` recibe `items: [{ source, destination }]` y `archive_files` recibe `sources`; el motor mira las rutas dentro de esos lotes (`policy/pathArgs.ts`) |
| `multimedia` | `jarvis_multimedia` (nativo) | `play_media`, `media_control` | Reproducir y controlar música y video (YouTube, Spotify). Son `PROCESS_CONTROL` con nivel verde: no piden confirmación con los niveles encendidos, y no dejan nada en el disco |
| `terminal` | `jarvis_terminal` (nativo, compuesto: `src/tools/composite.ts`) | `run_command`, `system_info`, `stop_process`, `pc_settings`, `power`, `open_on_screen`, `clipboard` | Las herramientas de sistema son comandos de terminal que no hace falta escribir: una sola ruta y Decisión 2 elige entre las 7. `run_command`: solo Windows/PowerShell; ver detalle operativo en [`../operacion/WINDOWS_TERMINAL.md`](../operacion/WINDOWS_TERMINAL.md). Fuera de Windows la ruta se ofrece igual, sin `run_command`. De sistema: `system_info` absorbe los procesos (`section: processes`), los puertos, la red y la fecha. Niveles: leer es verde; cambiar un ajuste, bloquear, suspender, escribir el portapapeles y abrir una app son amarillos; reiniciar, apagar y cortar procesos son rojos. `open_on_screen` no devuelve contenido: para leer un archivo se usa `read_file` |
| `web` | `jarvis_web` (nativo) | `web_search`, `download_file` | Búsqueda y lectura web (usa internamente `free_search`: `search`, `fetch`, `read_doc`) y descarga de un archivo desde una URL `http(s)` con protección SSRF. `download_file` es `DOWNLOAD`: nunca verde, y su URL pasa por `policy/egress.ts` |
| `agents` | `jarvis_agents` (nativo) | `claude_code` | Delegación de un ítem entero a Claude Code (`claude -p`): cambios en un proyecto de código o una investigación larga con informe. Solo con `claudeCodeEnabled` y el comando instalado. Ver §4 |

Además, el catálogo declara entradas `internal: true` (`internalTool`, sin `prompt`: no se ofrecen a Decisión):
- `free_search` (`search`, `fetch`, `read_doc`): usadas internamente por `web_search`.

### Política de las tools que modifican

Toda tool que modifica el sistema pasa por las mismas capas, en este orden: Guard (DENY: patrones destructivos, regla B de las carpetas protegidas, la regla de peligro de su entrada del catálogo en su nivel `guard`) → lista de reglas (blocked y sensitive: las reglas de comando de `commandRules.ts` para `run_command`, las de peligro (`effects.danger`) del catálogo para las nativas, y la lista de `jarvis-config.json`) → pre-chequeo → `allowedDirectories` → confirmación del usuario → Decisión 3 → ejecución → verificación (poscondición en el disco por código y, si no hay nada que mirar, Decisión 4).

La regla de peligro (`effects.danger`) de cada nativa le da la misma clasificación que a su comando equivalente: `power` shutdown y restart son blocked (como `shutdown`); `delete_file` de una raíz de disco o de Windows es guard, y de una carpeta del sistema o personal entera es blocked; descargar, escribir, copiar, mover o convertir un script o un ejecutable es sensitive.

Efecto de cada nivel: blocked se rechaza con modo automático o con niveles (`tool_rejected`, sin cerrar la tarea) y se le pregunta al usuario sin ellos; sensitive lo decide Decisión 3 con el umbral estricto (0,65) en modo automático y, con niveles, además se le pregunta al usuario. Niveles de aprobación: verde sin confirmación ni Decisión 3, amarillo con Decisión 3 estricta (y confirmación sin modo automático), rojo siempre confirma el usuario. `tests/native_policy_matrix.test.ts` recorre estas combinaciones con proveedores reales.

## 2. Contrato e infraestructura (`src/core/tools/`)

- **`ToolProvider` (`provider.ts`)**: contrato único que implementa tanto cada servidor MCP como cada proveedor nativo (`callTool(name, args, { signal, timeoutMs, taskId, host })` y `onTaskEnd(taskId, outcome)`).
- **`ToolHost` (`host.ts`)**: pasarela inyectada a herramientas compuestas; solo permite invocar las `dependencies` declaradas y registra cada sub-llamada en la traza.
- **Resultado estructurado (`result.ts`, `extractors/structured.ts`)**: los proveedores nativos devuelven `structuredContent` y `_meta` con `schema: 1` (`text` para el modelo, `raw` para ref, `data` y `meta` para señales del motor y traza). `data.truncated` (booleano) indica si el proveedor recortó contenido: solo entonces se crea una ref; si falta, el extractor compara `raw` con `text` (`web_search`). Las refs son solo para depurar y para el pre-chequeo.
- **Orden**: `sortByCatalog` fija el orden de opciones en D2 (el de cada archivo de `catalog/`).
- **Política de repetición (`repeatPolicyOf`)**: `strict` por defecto, `retry_failed` (`web_search` y las búsquedas y listados de `files_read`), `allow` (continuación `{ pid }` en `run_command`) o `rerun` (comandos de comprobación/compilación en `policy/rerun.ts`).

### Cómo se declara una herramienta

Una herramienta es un objeto `tool({ … })` en el archivo de su ruta: `catalog/filesRead.ts`, `filesWrite.ts`, `terminal.ts`, `multimedia.ts` o `web.ts`. Todo lo que el sistema sabe de la herramienta está en ese objeto (el índice `catalog/index.ts` las junta y rechaza duplicados de clave y de nombre al arrancar); su ejecución está en `src/tools/<grupo>/`. Cuando una herramienta tiene lógica propia grande, el módulo de la herramienta (`archiveFiles.ts`, `systemInfo.ts`, `downloadFile.ts`) queda como punto de entrada y su carpeta homónima agrupa las piezas (`archive/`: formato ZIP, lectura, escritura y acciones; `systemInfo/`: lector, secciones y argumentos). Los campos van agrupados según quién los lee (formato completo y validaciones en `catalog/define.ts`):

| Grupo | Campos | Quién lo lee |
|---|---|---|
| (raíz) | `route`, `name`, `capability` | `route` da el servidor (`ROUTE_SERVERS` en `types/routes.ts`); `capability` da `requiresApproval` y `mutates` |
| `prompt` | `criterion`, `params`, `derived` | **El modelo.** `criterion` (máx. 80 caracteres): D2 elige la herramienta por este texto y el generador de argumentos lo ve como `TOOL:`. `params`: parámetro → ayuda (máx. 240), y a la vez la lista de parámetros que se ofrecen (sin `params`, se ofrecen todos los del proveedor). `derived`: qué hacer si llega vacío un parámetro que sale de los datos |
| `behavior` | `repeat`, `emptyIsError`, `repeatByArgs`, `composesFromReads` | El motor: anti-bucle, salida vacía = error, vista de lecturas |
| `limits` | `timeoutMs`, `argCaps` | El plazo de la llamada y el recorte de los strings de `args` |
| `effects` | `tier`, `disk`, `writes`, `danger`, `egress`, `verify` | Obligatorios `tier` y `disk` si `capability` modifica el sistema (no compila sin ellos). `tier`: nivel de aprobación según los argumentos (`policy/tiers.ts`). `disk`: poscondición que se comprueba en el disco, o `"none"` (`engine/call/postcondition.ts`). `writes`: argumento que nombra lo que deja escrito. `danger`: la misma clasificación que el comando equivalente (Guard y lista negra). `egress`: sus argumentos salen a internet. `verify`: lo que el código ya responde de la verificación del resultado. Los bloques comunes están en `catalog/effects.ts` |

**Agregar o quitar una herramienta:** agregar es crear su módulo de ejecución en `src/tools/<grupo>/`, sumarla al proveedor del grupo y declarar su objeto `tool({ … })` en el archivo de su ruta (con `effects` si modifica el sistema); quitar es deshacer esos tres pasos. No hay tablas por nombre en otras carpetas: el nivel, la poscondición, el destino y las reglas de peligro salen de ese objeto.

**Dónde se edita cada texto que lee un modelo**

| Qué | Dónde |
|---|---|
| Criterio de **ruta** (D1) | `ROUTE_OBJECTS` en `models/prompts/decision.ts` |
| Criterio de **herramienta** (D2) y línea `TOOL:` del generador | `prompt.criterion` de la herramienta en `catalog/<ruta>.ts` |
| Ayuda de un **parámetro** | `prompt.params` de la herramienta |

Los proveedores no traen descripciones: su esquema declara solo tipos, enums y límites, y el modelo recibe el criterio y la ayuda del catálogo (`tools/modelSchema.ts`, `applyDestination`). La única excepción son los dos campos de los elementos de `items` en `move_file` (`source` y `destination`): el catálogo solo anota el parámetro de primer nivel, así que esas dos descripciones viven en el esquema del proveedor. `/api/providers/<servidor>/tools` y `/discover-all` devuelven las herramientas nativas como Jarvis las ofrece (con el criterio y la ayuda del catálogo); las de un servidor externo (`free_search`), tal cual.

## 3. Pipeline de `web_search` (`src/tools/web/`)

Organización del código: `webSearchProvider.ts` orquesta la búsqueda; `search/` guarda sus nombres y umbrales (`config.ts`), tipos y funciones puras (`helpers.ts`); `download_file` vive aparte (`downloadFile.ts` y `download/`: argumentos, protección SSRF, destino, transferencia por stream).

Busca en internet o lee hasta 5 URLs explícitas y devuelve fragmentos **literales** con fuentes y fechas (sin síntesis generativa dentro de la tool).

- **Argumentos**: `need` (pregunta directa, máx. 300 chars), `urls` (hasta 5 HTTP/HTTPS), `freshness` (`day`/`week`/`month`/`year`), `domains` (hasta 5). Plazo del catálogo: `150 s` (`145 s` efectivos internos).
- **Flujo**:
  1. Llama a `free_search:search` en JSON (8 resultados, `max_age_hours: 24`, filtros opcionales). Si recibió `urls`, pasa directo a `fetch`.
  2. Si `webSearchUseJudge` está activo (`config.ts`), `Decision20Engine` (`FragmentJudge`) puntúa los extractos viendo `TODAY`. Si alguno alcanza `0.5` (`found`, `JUDGE_FOUND`), devuelve hasta 3 sin bajar páginas.
  3. Si ninguno responde, lee **una página por vez** (`fetch`, máx. 3), limpia HTML/navegación, parte en fragmentos de 500–800 caracteres, BM25 elige 6 candidatos y el 2B los puntúa (corte al alcanzar `found`). Como último recurso ante páginas truncadas (~50 000 chars), lee tramos con `read_doc` (hasta 12).
  4. **Sin juez (`webSearchUseJudge: false` o fallo/timeout de 20 s)**: lee hasta 3 páginas y ordena por cobertura léxica (BM25); estado máximo `partial` (≥ 0.34), nunca `found`.
  5. Si con filtros no hubo material, reintenta una vez sin filtros y avisa en el texto.
- **Guardas**:
  - **Versión (`guardVersions`)**: si `need` menciona una versión `X.Y.Z` ausente en el fragmento, limita la probabilidad por debajo de `found`.
  - **Fechas**: lista `Sources: [n] título — url (dated AAAA-MM-DD)` indicando la fecha de página o snippet.
  - **Seguridad (`policy/egress.ts`)**: rechaza URLs locales/internas o con credenciales y exige confirmación humana obligatoria (aun con `autoMode`) si la consulta contiene rutas de usuario o posibles secretos/tokens.
- **Referencias MCP y pendientes**: detalle de `free-search-mcp` en [`../operacion/free_search_mcp.md`](../operacion/free_search_mcp.md).

## 4. Delegación a Claude Code (`src/tools/agents/`, `engine/call/delegate.ts`)

- **Argumentos por código** (`codeArgs` en el catálogo): el generativo no redacta el encargo. `launchArgs` arma una plantilla fija: objetivo del ítem, pedido literal, hallazgos de la tarea, rutas y URL que escribió el usuario, carpeta de trabajo (la primera carpeta existente que nombró el usuario, si no `claudeCodeWorkdir`) y el sobre de la configuración (`claudeCodePermission`, `claudeCodeNetwork`, `claudeCodeMaxMinutes`, `claudeCodeModel`). No va la memoria, el entorno ni secretos.
- **Sobre → banderas:** `read` = `Read,Glob,Grep,LS`; `edit` agrega `Edit,Write,MultiEdit,NotebookEdit` y `--permission-mode acceptEdits`; `full` agrega `Bash`. Sin red, `--disallowedTools WebFetch,WebSearch`. El encargo va por la entrada estándar; el proceso no hereda los secretos de Jarvis ni las variables de una sesión de Claude Code que lo haya lanzado.
- **Aprobación:** lanzar es rojo (`DELEGATION`): lo confirma el usuario viendo carpeta, permiso, red y minutos, también con modo automático. Seguir el mismo encargo (`{ pid }`, `{ pid, input }`) es verde. La carpeta tiene que existir, estar en `allowedDirectories` y no tocar el proyecto ni los datos de Jarvis. El Guard escanea solo `workdir`.
- **Estados:** cada llamada espera hasta su plazo (5 min) y vuelve con `running` (la escalera lo sigue con R1 y `{ pid }`, sin D4), `waiting_input` (el agente pidió algo: se le pregunta al usuario y la respuesta sigue la sesión con `--resume`), `done` o error. `maxMinutes` corta el proceso. El `pid` es el número del encargo (impar), no un proceso del sistema.
- **Verificación:** `status: done` aprueba por código (`verify.doneWhen`), con la lista de archivos agregados, cambiados y borrados contra el checkpoint de la carpeta (nombre, tamaño y fecha; sin `.git` ni `node_modules`) y el informe del agente. El diario no copia lo que cambia el agente (`undo: "none"`).
- **Ruta:** D1 la ofrece como una ruta más (también al cambiar de ruta en R3). Si el paso, o el pedido con un plan de un ítem, nombra a «Claude Code», la ruta la fija el código.
- Al terminar la tarea, por la causa que sea, se cortan sus encargos.

