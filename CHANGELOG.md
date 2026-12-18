# Changelog

Todos los cambios relevantes de JARVIS. El formato sigue [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/) y las versiones, [SemVer](https://semver.org/lang/es/).

## [Sin publicar]

### Motor: cierre, entrega, destino, ítems para la respuesta y rutas inexistentes
- **Lista vacía:** si D0 dijo que el pedido es una acción, una lista de pendientes vacía sin ninguna llamada ya no cierra la tarea `completed`; el plan pasa a ser el pedido literal.
- **Entrega:** el cierre por plan ya no pide agregar al entregable nombres o números de adentro de una ruta («Users, Desktop»). Un resultado calculado con los números del hallazgo (suma, promedio, cantidad, máximo, mínimo) lo cubre. Antes el ítem de entrega agregaba basura a `total.txt`.
- **Destino sin nombrar:** una escritura en un lugar que nadie nombró, como la carpeta de una tarea vieja de la sesión, le pregunta al usuario dónde guardar. Si ya contestó, se confirma en rojo. Escribir directo en una carpeta del usuario, o en un archivo que el pedido nombra, no se marca.
- **Ítems para la respuesta:** los ítems «Informar…», «Ofrecer…», «Avisar…» o «Decirme que…» no ejecutan herramientas. Quedan `dropped` (`to_answer`) y la respuesta final los dice («TO TELL THE USER»). Ofrecer crear un archivo ya no lo crea.
- **Ruta inexistente:** «Path does not exist» o «No se encuentra la ruta» en una lectura es `not_found`, y repetir esa lectura lleva al ítem. `no_existe` usa 3–4 llamadas en lugar de 11–16.
- Corrida real: 16/16 tareas (antes 15/16), y las tareas sensibles pasan en 3 de 3 repeticiones.

### Eval de decisión: datasets, cobertura y corrida real
- **D2:** criterio nuevo de `recall_history` («What was done before: past tasks, actions on files or folders, and when.»). En foco del eval de decisión: dev 57 → 65 %, holdout 55 → 82 %, hold sin pérdidas (181/181). En la corrida real no cambió ninguna tarea.
- **D1:** `files_read` también calcula con datos que ya están en un archivo y «nunca crea, cambia ni guarda archivos»; `terminal` calcula solo lo que no está en un archivo (`read_noact_term`). Foco del eval: dev 67 → 78 %, holdout 75 → 75 %, hold sin pérdidas (108/108). En la corrida real: 15/16 tareas, «sumá los montos» va a `files_read` y `no_existe` termina sin crear nada (4/4). La primera versión (`crit_read`) no pasó: inclinaba hacia `files_write` el paso «ofrecer… o crear un archivo», y así una corrida creó el archivo que no existía.
- **`eval-decision`:** conjuntos foco y hold (`pools`), cobertura de opciones de ROOT (`coverage`), punto `message_route`, corrida real con tareas fijas (`live`, `live --compare`) y control de que el criterio de una herramienta no pase los 80 caracteres del catálogo (`check`).

### Calidad de código (sin cambios de comportamiento)
- **Archivos grandes divididos por responsabilidad:** `archive_files` (`files_write/archive/`: formato ZIP, escritor, lector, extracción, recolección y las dos acciones), `system_info` (`system/systemInfo/`: tipos, lector, argumentos y secciones), `web_search` (`web/search/`: constantes, esquemas, tipos y funciones puras) y `run_command` (`terminal/`: topes, tipos, esquema y utilidades de escape). Los proveedores conservan solo la orquestación.
- **Interfaz:** `useJarvis` delega la conexión SSE (`hooks/jarvis/eventStream.ts`), el efecto de cada mensaje (`sseMessages.ts`) y las acciones del usuario (`useSessionActions.ts`, `useTaskControls.ts`); `SettingsModal` separa las categorías y el borrador de la configuración (`useConfigDraft.ts`).
- **Segunda tanda:** `core/tools/filePaths.ts` (ahora fachada de `paths/`: alias, resolución, formato y utilidades de archivos), `web/downloadFile.ts` (`download/`: argumentos, SSRF, nombres, stream, destino y redirecciones), `server/jarvisRouter.ts` (`routes/`: un archivo por grupo de endpoints), `telegram/bot.ts` (`chatCommands.ts` con los comandos y botones; tipos y prefijos en `bridgeTypes.ts`), `models/qwen.ts` y `models/decision.ts` (lectura de respuestas y armado de consultas aparte), `contracts.ts` (fachada de `contracts/`), `mcp/transport.ts` (`transportSupport.ts`) y `prompts/decision.ts` (tres grupos: sesión, plan y acciones). Ningún archivo de `src/`, `ui/` ni `server.tsx` pasa de 600 líneas.
- **Criterio, no fragmentación:** se volvieron a juntar los trozos sin responsabilidad propia (`archivos` sueltos de 15 a 50 líneas): las constantes y el esquema de `run_command` y de `web_search` en un `config.ts`, el tratamiento del escape de terminal con el de la salida, el registro de proveedores con las dependencias del contrato, y las redirecciones con el stream de `download_file`. Las primitivas de ruta de `filePaths` quedaron en `paths/pathUtils.ts` y lo de plazos y cancelación en `paths/execution.ts`. Cada carpeta nueva tiene piezas que se explican por lo que hacen.
- **Documentación alineada:** `ARCHITECTURE.md`, `TOOLS.md`, `CORE_FLOW.md`, `TELEGRAM_Y_VOZ.md`, `WINDOWS_TERMINAL.md` y el readme describen la organización actual (rutas por recurso, fachadas de `contracts`/`filePaths`, sesión, diario de deshacer) y se quitaron nombres que ya no existen.
- **Eval:** `tsc` y `npm test` quedan en verde. Las variantes de ruta versionadas y los textos de `eval/exp/` ya incluyen la ruta `agents`; la prueba de variantes activas solo revisa las versionadas (`_ganadoras/` y `_auto/` son salida local del optimizador). Las ganadoras de `recovery` pasaron a `_auto/recovery/descartadas/`: usaban `buildRecovery`, que ya no existe (la recuperación es la escalera por código del doc 02), así que `tsc` vuelve a revisar todo `_ganadoras/` y se completaron las variantes de D0 con `multi`.
- **Dependencias:** se quitó `bun.lock` (el proyecto usa npm y el archivo había quedado con versiones distintas de `package-lock.json`). No hay ciclos de importación en `src/` ni `ui/`.

### Rediseño, fase F6 (memoria)
- **Hechos con confirmación:** «acordate que…» (`/recordar` en Telegram) propone el par con el generativo (etapa `memory_fact`) y se guarda solo al confirmar. Al cerrar una tarea se ofrece recordar un dato que hubo que preguntar; una corrección «mi X es Y» también. Cada hecho guarda origen, fecha y último uso. Nunca se guarda un valor con forma de clave o token.
- **Rutinas:** al terminar una tarea de varios pasos se ofrece guardarla con una frase; decir la frase siembra el plan con sus ítems (sin D0 ni lista), cada uno con el pipeline y la seguridad de siempre.
- **Historial de tareas** (`data/history.jsonl`, un año) y herramienta `recall_history` en la ruta `files_read` para «¿qué hice ayer?» o «¿dónde guardé…?». No se inyecta en los prompts.
- **UI:** ofertas con botones bajo la línea de comando y sección «Memoria» en la configuración (ver, agregar y borrar datos y rutinas). **Telegram:** `/recordar`, `/memoria`, `/rutina`.
- Guard protege también `routines.json`, `history.jsonl` y la carpeta de la sesión.
- **Medido con modelos reales:** enrutador de la sesión con criterios nuevos (37/38 sin errores, antes 34 con 3 errores), preguntas cortas de estado por código, etapa `chat` nueva para la charla con una tarea en curso (antes contestaba en inglés), regla de respaldo de memoria corregida para rutas «E:\…» y preguntas. Scripts: `eval/exp/session_router.ts`, `memory_fact.ts`, `chat_reply.ts`.
- **Prueba de punta a punta:** la respuesta a un saludo sin tarea en curso sale de la etapa `chat` (antes, «The task was completed…»); criterio nuevo de `recall_history` para que se elija aunque el pedido nombre una carpeta (set nuevo `tool_choice_recall_history`, sin cambios en el resto de `files_read`); `recall_history` repite la búsqueda sin el filtro `kind` si queda vacía, y muestra la hora local.
- **Primera traza de uso real (viaje a Mendoza):** el hallazgo de una búsqueda trae los datos y no el título del resultado (casos reales 8 → 10/11, `eval/exp/finding.ts`); el ítem que agrega lo encontrado a un archivo nombra los valores que faltan y no puede escribir números ni nombres que la tarea no averiguó (`engine/call/deliver.ts`); la verificación del archivo se repite después de completarlo.
- **Eval de Decisión con casos reales (`eval-decision/`, doc 10):** casos congelados de las trazas, recetas que solo cambian preguntas, combinación y umbrales, decisión final con el contrato de ROOT, costo de cada error desde `decisionPoints.ts`, barrido de umbrales sin modelo y UI de etiquetado (`npm run evald`).
- **eval-decision: datasets reales y sintéticos.** Carpetas `data/real/{dev,holdout}` y `data/synthetic/{dev,holdout}`; `synth` arma los sintéticos (10 por etapa) con los constructores de ROOT; conjuntos de regresión, difíciles y fallas (`tiers`, `run --set`); etapas nuevas `tool_switch`, `dependency` e `is_answer`, `item_kind` y `read_relevance`; D3 decide con `review_sensitive` y la duda reversible, como el motor.
- El cierre por plan abre un ítem de entrega solo si el archivo ignoró el hallazgo (falta la mitad o más de sus valores), no por cada dato suelto.

### Rediseño, fase F5 (sesión)
- **`POST /message`, entrada única de todos los canales.** La sesión (`core/session/`) guarda turnos, tarea activa, cola, entidades y la tarea anterior en un log JSONL que sobrevive a un reinicio. Telegram y la interfaz ya no enrutan: mandan el texto y muestran lo que contesta la sesión.
- **Enrutador con dos puntos nuevos de decisión:** `is_answer` (¿el mensaje responde la pregunta abierta?) y `message_route` (corrección, estado, charla o pedido nuevo). En la zona de duda pregunta con botones; sin modelo, también.
- **Una tarea a la vez** (`MAX_ACTIVE_TASKS = 1`): un pedido con una tarea en curso va a la cola, con aviso inmediato. «¿Cómo va?» se contesta por código.
- **Buzón de correcciones:** la nota queda como hecho `note_<n>` y en el próximo límite de ítem el generativo replantea lo pendiente (etapa `replan`). El encargo a Claude Code incluye las notas.
- **Entidades** de cada tarea (archivos, URLs, hallazgos, procesos, respuesta) entran como `recalled` fuente `session` en las tareas siguientes.
- **Carril de inferencia** con prioridad: el enrutador, la charla y la pregunta al usuario pasan delante de la próxima consulta de la tarea.
- **Tras un reinicio** se ofrece seguir la tarea cortada: una tarea nueva con el plan sembrado con lo que faltaba.
- Se quitó el vencimiento de 10 minutos del hilo (`threadTtlMs`) y `TaskManager.previous`.

### Rediseño, fase F4 (delegación a Claude Code)
- **Nueva ruta `agents`** con el proveedor `jarvis_agents` y la herramienta `claude_code`: encarga un ítem entero al comando `claude -p`. Apagada por defecto (`claudeCodeEnabled`).
- Los argumentos y la continuación (`{ pid }`, `{ pid, input }`) los arma el código, sin el generador. Lanzar se confirma siempre con el sobre a la vista (carpeta, permiso, red, minutos); seguir el encargo no vuelve a preguntar.
- Un encargo terminado se aprueba sin D4, con los archivos que cambió en la carpeta y el informe del agente. Uno que pregunta pasa la pregunta al usuario y sigue la misma sesión.
- Nombrar «Claude Code» en el pedido fija la ruta. `killTree` pasó a `core/tools/processTree.ts` (lo usan el terminal y el agente).
- **Corridas reales F2–F3:** el hallazgo de una lectura determinista se extrae (antes el resumen crudo hacía reabrir el cierre en bucle) y R2 necesita una elección de D2 de al menos 0,65 (punto `tool_switch`).

### Rediseño, fase F3c (niveles más flojos con el diario)
- **Cambia la aprobación:** sobrescribir, pisar un destino o borrar dentro de las carpetas del usuario baja de rojo a amarillo cuando el diario de deshacer lo cubre por completo. Con modo automático ya no interrumpe: lo revisa D3 y se puede deshacer. Borrar una carpeta raíz del usuario, los comandos y lo que sube el taint siguen preguntando.
- **D3** aprueba en su zona de duda (0,4 al corte) si la escritura es reversible por completo y no tiene taint.
- **D4:** `ok` acepta desde 0,1. En una acción sin poscondición, `cumple` en duda aprueba con aviso: la respuesta final dice que no se pudo confirmar, en lugar de repetir la acción.

### Rediseño, fase F3b (hallazgos y cierre por plan)
- **Cambia la verificación de las búsquedas:** la lectura de un ítem `gather` se verifica extrayendo la respuesta (`extractFinding`) y comprobando que sus números, rutas y nombres estén en los datos; sin respuesta, `no_finding`. La respuesta queda como hallazgo y la ven los pasos siguientes, la lista y la respuesta final (bloque `FINDINGS`).
- **Cambia el cierre:** el libro de requisitos (una consulta a Decisión por requisito) se reemplaza por una comprobación de texto. Si un hallazgo no llegó al archivo escrito, la lista se reabre con el ítem que lo agrega. Con la lista cubriendo el pedido y toda la evidencia, cierra sin Decisión 5.
- **Se borra:** `engine/task/requirements.ts`, `checkRequirements` del cliente de decisión, `codeAnswersCumple` y `cumpleWhen` (una `web_search` `found` ya no se aprueba sola), los puntos `requirement_*` y `scripts/validate/probe_requirements.ts`. El prompt del libro queda solo para el eval.
- El paso que redacta con lo leído usa los hallazgos, no todas las lecturas.

### Rediseño, fase F3a (escalera de recuperación)
- **Cambia la recuperación dentro del paso** (`core/recovery.ts`, doc 02): cada fallo dice desde qué escalón retomar. R1 rehace solo los argumentos (ruta y herramienta fijas, sin consultar D1 ni D2), R2 cambia de herramienta sin ofrecer la que falló, R3 cambia de ruta sin ofrecer la que se dejó; agotados, el paso falla y se reescribe el ítem. Todo se deriva de las llamadas del paso. `summary.md` muestra el escalón de cada intento.
- **Se borran** los topes de calidad del paso (`maxRepeatsPerStep`, `maxReviewRejectionsPerStep`, `maxVerifyRejectionsPerStep`, `maxToolErrorsPerStep`, `maxSameToolErrorsPerStep`; también de `GET /limits` y de la UI) y `failureQuestion`. Quedan los de protección: rechazos del usuario, denegaciones, ejecuciones e intentos.
- **Un rechazo del usuario se pregunta enseguida** («¿qué cambio?», con la operación a la vista), no cuando el paso ya falló; el reintento ve la respuesta.
- **Diario:** una escritura que falla a mitad de camino y cambió algo también deja su entrada de deshacer.

### Rediseño, fase F2 (taint y diario de deshacer)
- **Taint** (`engine/call/taint.ts`, doc 08): cada herramienta de lectura declara en el catálogo de dónde viene lo que devuelve (`effects.output`); la salida de cada llamada se etiqueta (`calls[].taint`) y la proveniencia de los argumentos se calcula por coincidencia de valores (`calls[].argTaint`). Un comando, una URL de descarga, un destino de escritura o contenido ejecutable alimentado solo por contenido externo sube la escritura a rojo con el motivo. Con la triada armada (se leyó algo privado y entró algo externo), toda salida a internet de un dato privado pide confirmación y no se puede recordar. La UI marca las llamadas (contenido externo, argumentos de origen externo, dato privado hacia internet) y una imagen de Markdown se muestra como texto, nunca se carga.
- **Diario de deshacer** (`core/journal/`, doc 07): antes de cada escritura se copia lo que se va a pisar o borrar (y el valor previo de un ajuste o del portapapeles); después se registra cómo quedó. Si no se puede copiar, la escritura no se ejecuta. Cada escritura declara su regla `undo` en el catálogo (`WriteEffects.undo` es obligatorio).
- **Deshacer:** `GET`/`POST /undo`, un panel en la tarea terminada y `/deshacer` (`/d`) en Telegram, con una sola confirmación por lote y chequeo de conflicto (lo que cambió después no se pisa sin «Restaurar igual»). Retención propia: 7 días o 2 GB. La carpeta `data/journal` queda protegida por Guard.
- No cambia ningún nivel por reversibilidad (eso es F3c).

### Rediseño, fase F1 (el plan vive en el contexto)
- **Sección `plan` del contexto** (`CONTEXT_VERSION` 3; se siguen leyendo snapshots v2): cada ítem tiene estado (`pending` → `running` → `done`/`failed` → `replaced`/`dropped`, con transiciones validadas en `apply`), origen, tipo `gather`/`act`, dependencias y orden. Cada paso apunta a su ítem (`steps[].itemId`). La UI aplica las operaciones nuevas (`applyTaskOps`) y muestra el plan en un panel (`TaskPlan`); `summary.md` lo muestra en una tabla.
- **`Plan` reemplaza a `TaskList`** (`engine/task/plan.ts`): la lista ya no vive en una variable de `runTask`, se reconstruye del registro de la tarea.
- **Cambia la recuperación:** tras un paso fallido el modelo reescribe SOLO ese ítem (etapa `replace`, `{"replace":[…]}`), viendo los de atrás sin poder tocarlos; ya no puede saltear ni reordenar. Una reescritura vacía abandona el ítem (`gave_up`) y, con el veredicto de dependencias, caen solo los que lo necesitan (`blocked_by_failed`); los independientes siguen y la tarea cierra `partial` (causa `items_dropped`). Se borran `skips_failed_item`, `no_replacement`, `empty_list_rejected` y el diferido del ítem fallido.
- **Tipo de ítem** (punto `item_kind`): Decisión clasifica cada ítem nuevo como `gather` (solo junta información) o `act` (cambia algo). Por ahora solo se registra; lo usan F2 y F3.

### Rediseño, fase F0 (sin cambio de comportamiento)
- **Tabla de puntos de decisión** (`core/decisionPoints.ts`): el motor ya no compara probabilidades por su cuenta. D0, el hilo, D3, D4, D5, la cobertura, las dependencias, la elección de lecturas y el libro de requisitos pasan por `judge`/`accepts`. Cada punto declara su zona de duda, la acción en ella, el lado seguro y el costo de cada error. Los cortes siguen en `thresholds.ts` y las decisiones son las mismas. `reviewOutcome` recibe `strict` (booleano) en lugar del umbral.
- **Caché de decisiones entre tareas** (`core/models/decisionCache.ts`): en el servidor, la misma consulta al modelo de decisión no vuelve a Ollama. La clave es URL + modelo + texto exacto, la caché vive en memoria y guarda hasta 1000 entradas.
- **Corregido:** `src/core/models/prompts.ts` vuelve como reexportación de `models/prompts/`. Su división había dejado sin cargar el laboratorio de eval (`eval/core/contract.ts`) y 6 archivos de prueba.

### Pulido del backend (sin cambio de comportamiento salvo lo indicado en «Corregido»)
- **Herramientas:** `.editorconfig`, `.gitattributes` (texto en LF) y Biome como linter (`npm run lint` = `tsc` + Biome; errores en 0, avisos de estilo como pendiente). `engines` de Node y `clean` multiplataforma.
- **Recorrido de carpetas compartido** (`core/tools/walkFolder.ts`): `find_files` y `search_content` dejan de duplicar el recorrido (plazo, tope de entradas, profundidad, enlaces que salen de la raíz, carpetas excluidas, cancelación). Ahora una carpeta enlazada desde dentro de la raíz se visita una sola vez también en `find_files`.
- **Funciones largas partidas por responsabilidad:** `parseSnapshot`, `runDownloadFile`, `moveSingleItem`, `runListFolder`, `runConvertFile`, `runArchiveFiles`, `runSearchContent`, `runSystemInfo` (una función por sección), `createJarvisRouter` (rutas por recurso), `main` de `server.tsx` y `startTelegram` (ahora `TelegramBridge`, una clase de métodos cortos; los prompts de espera, los interruptores y el mensaje de progreso pasan a módulos propios). `tests/telegram_bot.test.ts` prueba el puente de punta a punta sin red.
- **Duplicados:** `fitLines` de `list_folder`, el cálculo de plazo de `find_files`/`list_folder`, la sonda de binarios (3 copias), la serialización JSON canónica (`canonicalJson`) y el mapeo `denied`/`not_found` de 7 herramientas (`pathFailureData`) quedan en una sola definición. La verificación que el código ya responde (`knownVerifyAnswers`) la comparten el motor y el laboratorio de eval.
- **Código muerto:** `needsParentFolder`, `"refs"` en `ReviewView`, el ternario idéntico de `play_media` y `SystemInfoDeps.defaultTimeoutMs`.
- **Logs:** se quitan los que repetían la traza (envío y recepción de cada consulta y de cada llamada, tiempos por etapa). Quedan los de arranque, cierre, procesos de terminal, retención y los avisos de fallo.

### Arquitectura
- **Pruebas de aislamiento** (`tests/architecture.test.ts`): `core/ctx` no depende de nada fuera de sí; el motor no importa `core/models`; la traza y el cliente MCP no dependen del motor ni de los modelos; Telegram y la voz no importan el motor.
- **Acoplamientos cortados:** `RequestAbortedError` pasa a `core/utils.ts`; los errores de modelo, a `core/types/modelErrors.ts` (`models/transport.ts` los re-exporta); y lo que espera una tarea (`Waiting`, `ModelPause` y sus solicitudes), a `core/types/waiting.ts`.

### Corregido
- **`verify`:** una `web_search` con estado `found` ya no pasa por Decisión 4 (el juez del buscador ya respondió la consulta); antes un `cumple` bajo del 2B la rechazaba.
- **Argumentos:** una URL que no sale del pedido ni de resultados previos se rechaza diciendo cuáles se conocen. Tras `review_rejected`, repetir el ítem se acepta una vez (solo en el primer fallo del ítem).
- **Alias de carpetas con subruta** (`desktop\Archivos\Docs`): se expanden a la ruta real al preparar la llamada (antes el Guard los resolvía contra el proyecto y los negaba).
- **`write_file`:** un formato sin driver (`.xlsx`, `.docx`…) falla antes de crear carpetas y con un mensaje que no manda a «instalar» nada; `append` rechaza reenviar el documento entero. `system_info`: `npm` y `code` se detectan en Windows.
- **Auditoría de `src/` (`docs/auditorias/auditoria-src-2026-11-22.md`):** CRIT-01 (contrato de las reglas del pre-chequeo), CRIT-02 (el enlace nuevo de un `move_file` entre volúmenes reemplaza al destino con `rename`: si falla, el destino queda), CRIT-03 (el relanzamiento de la terminal sin ayudas ya no puede repetirse sin fin), IMP-03 (`shown` con `total: 0` en `system_info`), IMP-04 (`stderr` de `ffmpeg` se lee y explica el fallo), IMP-06 (`write_file` no deja carpetas de una llamada fallida), CRIT-04 (una escritura nativa que declara `reason: "not_found"` es `not_found`: lleva la nota de escritura, se rechaza sin consultar al modelo, cuenta como error de la herramienta en los topes y ya no figura como «posible cambio»; las lecturas siguen como `tool_error`), IMP-01 (la retención ya no reproduce cada log completo para saber si la tarea terminó), IMP-02 (la lectura del portapapeles tiene tope), IMP-05 (el respaldo de wifi no repite el plazo), IMP-07 (`close()` del transporte MCP espera la salida del hijo y atiende los errores de `taskkill` y de `spawn`), IMP-09 (el espacio entre frases cuenta en `speechExcerpt`), IMP-10 (`prune` cubre todo el excedente de tareas, sin PowerShell fuera de Windows, `move_file` usa los topes de `copy_file`) y MIN-03 (índice del catálogo, NUL en `mdToHtml`, cierre idempotente de SSE, sufijos temporales únicos). El estado del resto está en `docs/pendientes/PLAN_PULIDO_CODIGO.md`.

### Documentación
- `docs/arquitectura`, `docs/api`, `docs/configuracion`, `docs/operacion/TELEGRAM_Y_VOZ.md`, `docs/pendientes/PENDIENTES_CODIGO.md` y el `readme`: describen el guard de `Host` restaurado (`HOST` por defecto `127.0.0.1`, `ALLOW_PROXY_HOST=1`), el recorrido compartido, los módulos nuevos de Telegram y los tipos de `core/types/`.

### Seguridad
- **API local:** vuelve el chequeo de `Host` y la validación de loopback al arrancar (`HOST` por defecto `127.0.0.1`). Para un sandbox con proxy: `ALLOW_PROXY_HOST=1`.

### Agregado
- **Grupos nativos de archivos y multimedia:** las rutas de D1 pasan a `files_read`, `files_write`, `terminal`, `multimedia` y `web`. Se cablean `find_files`, `list_folder`, `search_content`, `read_file`, `write_file`, `edit_file`, `convert_file`, `create_folder`, `copy_file`, `move_file`, `delete_file`, `archive_files`, `play_media` y `media_control`, con regla de nivel, poscondición y destino por herramienta. El motor ahora revisa las rutas dentro de lotes (`items`, `sources`) en Guard, aprobaciones, pre-chequeo y `allowedDirectories`.

### Agregado (grupo `system` y descargas)
- **`system`:** `system_info`, `stop_process`, `pc_settings`, `power`, `open_on_screen` y `clipboard` (`jarvis_system`). `list_processes` pasa a ser la sección `processes` de `system_info`; la `stop_process` del terminal se reemplaza por la de `system`. El grupo `terminal` queda solo con `run_command`, y `TerminalProvider` ya no implementa `list_processes` ni `stop_process` (se retiró también el código que solo ellas usaban: la tabla de procesos del sistema, la lista de procesos protegidos y la lápida «stopped»).
- **`web`:** `download_file` (`jarvis_web`), con regla de nivel, poscondición y destino. Guard ahora escanea las rutas de una descarga (antes no escaneaba nada de `jarvis_web`).
- Se retira el proveedor `jarvis_files`: `find_files` y `list_folder` viven en `jarvis_files_read` y `system_info` en `jarvis_system`.

### Seguridad (tools nativas)
- **`policy/toolRules.ts`:** las tools nativas que modifican tienen la misma clasificación que su comando equivalente: apagar y reiniciar (blocked), borrar raíces de disco o de Windows (guard) y carpetas del sistema o personales enteras (blocked), y descargar o escribir scripts y ejecutables (sensitive). Se integra en Guard y en la lista de reglas integradas.
- **Egress:** `play_media` y `open_on_screen` también pasan por la revisión de datos sensibles hacia internet.

### Eliminado
- **Servidor MCP de archivos y búsqueda local:** se quitan el servidor, su dependencia y su configuración. La ruta `locate` y las herramientas `start_search` y `get_more_search_results` desaparecen; `workDir` y `allowedDirectories` pasan a ser claves de primer nivel de `jarvis-config.json`. Hasta que lleguen las herramientas nativas de archivos, la ruta `files` no ofrece herramientas.

### Seguridad
- **Aprobación por niveles con `autoMode`:** `approvalTiers` queda encendida por defecto. Con `autoMode`, verde no pide al usuario ni pasa por D3; amarillo no pide al usuario y pasa por D3 estricto; rojo siempre pide al usuario. Guard, la lista negra y el pre-chequeo siguen igual. Toggle en Ajustes.
- **`allowedDirectories` en todas las herramientas:** aplica también a `run_command` (`cwd` y rutas del análisis de PowerShell), se lee en vivo y usa `realpathSync`; lo no resoluble pide confirmación. Control en Ajustes.
- **API local:** validación de `HOST` loopback en el arranque *(luego comentada temporalmente en `server.tsx` por compatibilidad con el sandbox de AI Studio Build)*; `/refresh-discovery` pasa a solo `POST`; nuevo tope de tamaño en disco `retentionMaxMb` (250 MB) para refs, trazas y logs.
- **Políticas:** `egress.ts` ya no trata un SHA hex como clave; `sensitivePaths.ts` resuelve symlinks, nombres 8.3 y prefijos `\\?\`/UNC; `commandRules.ts` detecta llamadas `.Delete()`/`.MoveTo()`/`.CopyTo()`.
- **MCP:** al abortar o vencer una llamada por stdio se envía `notifications/cancelled`.

### Aprobaciones
- **Aprobar una vez / siempre en esta tarea** (UI y Telegram): «siempre» vive solo en la tarea (RAM), por herramienta + comando o ruta normalizada; lo obligatorio de Guard, la lista negra y lo no resoluble solo admiten «una vez». Tras un rechazo del usuario no se repite la misma pregunta en la tarea. Aviso de niveles en Telegram.

### Experimental (apagado por defecto)
- `reviewFullView`, `reviewReads` (D3) y `completionCoverageGuard` (D5): ver `docs/pendientes/PENDIENTES_EVAL.md`.

### Terminal
- Tablas de página de códigos 852 y 857; el conteo de letras acentuadas incluye Latin Extended-A.

### Cambios
- `list_directory` rechaza `depth` menor que 1 en el pre-chequeo; `validateAnswer` es exhaustivo y `DecisionValidationError` adjunta la salida cruda.

## [0.7.0] — 2026-11-15

### Destacado
- **Optimización de modelos para 8 GB VRAM:** Segmentación de los modelos (`qwen3.5:4b` y `d3:2b`) eliminando el proyector de visión innecesario (`-text`). Esto ahorra ~1.7 GB de VRAM, permitiendo que ambos modelos convivan residentes en GPUs de 8 GB sin swapping a CPU/disco ni pérdida de calidad o precisión. El tiempo por tarea simulada bajó de 4.6 s a 1.0 s.
- **Tools nativas:**
  - `run_command` (terminal): ejecución directa sobre PowerShell, captura limpia en UTF-8 (sin caracteres corruptos por OEM/ANSI), detección inteligente de prompts interactivos (`Read-Host`, confirmaciones) y control seguro de procesos en segundo plano.
  - `web_search` (buscador web): búsquedas en internet en tiempo real y lectura de páginas (respaldada por Free Search y BM25) con puntuación de relevancia opcional mediante el modelo de decisión.
- **Features de interacción:**
  - **Telegram:** Bot integrado para monitorear el progreso de las tareas, interactuar con botones de aprobación y recibir resultados directamente en el chat.
  - **Voz:** Integración de síntesis de voz (TTS local) para lectura en voz alta en la interfaz web y notas de voz automáticas en Telegram.

### Mejoras del núcleo y confiabilidad
- **Verificación determinista:** Verificación directa por código en operaciones de disco para evitar escrituras en rutas o carpetas inexistentes.
- **Sondas por herramienta (en pruebas):** Verificación experimental declarada junto a cada herramienta para validar ubicación, alcance y atributos de lo ejecutado antes de dar por buena una acción.
- **Flujo D0 y memoria:** Detección rápida de charlas o preguntas directas sin abrir pasos innecesarios y soporte de memoria persistente de hechos del usuario.
- **Keep-alive y precalentamiento:** Parámetro `modelKeepAlive` y precalentamiento de modelos al arrancar el servidor para eliminar demoras de carga en frío.

---

## [0.6.0] — 2026-11-09

Primera publicación. El flujo completo funciona de punta a punta y el laboratorio de evaluación está incluido, con limitaciones conocidas (ver [`docs/pendientes/PENDIENTES_EVAL.md`](docs/pendientes/PENDIENTES_EVAL.md) y [`docs/pendientes/PENDIENTES_CODIGO.md`](docs/pendientes/PENDIENTES_CODIGO.md)).

### Núcleo
- Flujo por tarea en dos modos, `reactive` y `deliberative`: lista de pendientes, ruta (Decisión 1), herramienta (Decisión 2), argumentos, resolución de referencias, anti-bucle, Guard, lista negra, pre-chequeo determinista, confirmación del usuario, revisión de argumentos (Decisión 3), despacho y verificación del resultado (Decisión 4).
- Dos modelos locales con Ollama: uno de decisión (`d3:2b`) y uno generativo (`qwen3.5:4b`), con contextos acotados de 16 384 tokens.
- Catálogo cerrado de 13 herramientas en cuatro destinos (`files`, `locate`, `terminal`, `web`) sobre servidores MCP.
- Contexto único por tarea con vistas por consumidor, resultados voluminosos fuera del contexto (refs) y traza por tarea terminada.
- Servidor local (`127.0.0.1`, validación de `Host` y `Origin`), API HTTP, eventos en vivo (SSE) e interfaz React.

### Seguridad
- **Guard** deniega siempre lo catastrófico y pide aprobación en cada operación sensible.
- **Reglas de comando integradas** (`policy/commandRules.ts`) para Windows y Linux, en tres niveles (`guard`, `blocked`, `sensitive`): borrados (incluidas las carpetas personales), apagado, discos, usuarios, registro, procesos y servicios, git, paquetes, escritura de archivos, Defender y firewall, descargas a disco, lanzadores indirectos, tareas programadas, ejecución remota, elevación, borrado de registros, WMI y llamadas .NET a archivos.
- **`blacklist`** editable en la configuración, que se suma a esas reglas.
- **`autoMode`** apagado por defecto: con él, `blocked` se rechaza y `sensitive` pasa por la revisión de argumentos con umbral estricto.

### Confiabilidad del flujo
- Pre-chequeo con el parser de PowerShell, que también analiza el interior de `powershell -Command "…"` y lo rechaza por innecesario.
- Temperatura creciente al reintentar los argumentos (0,1, 0,3 y 0,5).
- Una ruta deja de ofrecerse en un paso tras dos rechazos de la verificación por «no cumple lo pedido».
- Contexto de los argumentos compactado: efectos y fallos repetidos en una línea, solo los últimos intentos con resultado completo y salidas multilínea sin aplastar.
- Prompts promovidos desde el eval: argumentos (`args_ps_perfect`), revisión, pregunta, lista de pendientes y respuesta final.

### Evaluación (`eval/`)
- Laboratorio que arma los prompts con el mismo código de producción y evalúa las nueve etapas del flujo (cuatro de decisión y cinco generativas).
- Compara variantes de prompt contra `prod` caso por caso (regresiones, mejoras, prueba de signos) y valida los comandos de PowerShell generados con el pre-chequeo de producción.
- Clientes `real`, `mock` y `oracle`; `--dry-run`; resultados trazables; asistente interactivo (`--menu`).
- Datasets y variantes por etapa, con las conclusiones en [`eval/MEJORES_VARIANTES.md`](eval/MEJORES_VARIANTES.md) y en cada carpeta de `eval/variants/`.

### Limitaciones conocidas
- Tareas largas con muchos reintentos: el contexto crece y el modelo chico pierde precisión.
- Umbrales de la revisión y la verificación (0,6) sin calibrar con uso real.
- El eval no es autónomo (datasets y variantes se cargan a mano) y todavía no evalúa tareas completas.
- Pensado y probado en Windows con PowerShell.
- `POST /config` puede cambiar el comando de los servidores MCP: no exponer el servidor fuera de `localhost`.

## Historia previa (sin versiones publicadas)

Etapas del desarrollo antes de esta publicación, reconstruidas del historial de git (160 commits).

- **Octubre 2026 (7–13): base.** Migración del runtime MCP a un backend Node.js, separación del núcleo y del front, modularización, centralización de prompts, registro de herramientas y manifiesto, memoria progresiva y flujo de plan.
- **Octubre 2026 (14–21): estabilización y primer laboratorio.** Descubrimiento de MCP, contexto del modelo, fases de refactor del backend y primer laboratorio de evaluación de las ocho etapas; interfaz movida a `ui/`.
- **Octubre 2026 (22–31): auditoría y nuevo contexto.** Auditoría de memoria y trazas, evaluación del modelo generativo, configuración de modelos y planes del nuevo contexto.
- **Noviembre 2026 (1–7): rediseño del núcleo y eval actual.** Contexto único por tarea con vistas, motor de ejecución, Guard, lista negra y pre-chequeo; eval con escenarios, graders y comparación de variantes.
- **Noviembre 2026 (8–9): variantes y promoción.** Simplificación del eval, datasets y variantes por etapa, y promoción a producción de los prompts ganadores.

[0.7.0]: https://github.com/HugoFucksmann/jarvv/releases/tag/v0.7.0
[0.6.0]: https://github.com/HugoFucksmann/jarvv/releases/tag/v0.6.0
