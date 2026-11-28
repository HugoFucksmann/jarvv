# Flujo de Ejecución y Orquestación

## 1. Ciclo de Vida
1. **Recepción**: la instrucción entra por `/process` con un modo (`reactive` o `deliberative`). La fachada crea el contexto de la tarea, lo registra y lanza `runTask` en segundo plano.
2. **Entrada y estrategia (`runTask`)**:
   - En **reactivo**, antes de generar pendientes: `detectContinuation` consulta si continúa la tarea anterior en RAM (`thread`) y **D0** (`classifyRequest`) clasifica la solicitud en `chat` (cierra `completed` sin llamadas y contesta en la respuesta final), `single` sin hilo (saltea el LLM de pendientes y usa la solicitud literal como único paso) o `multi` / con hilo (entra al bucle normal de pendientes).
   - En **deliberativo**, planifica y pide confirmación antes de ejecutar (§3). `runTask` es el único que decide cuándo y cómo se cierra la tarea.
3. **Ejecución por pasos**: cada paso consulta el destino (Decisión 1) y ejecuta llamadas (§4) hasta que una queda aprobada o el paso falla.
4. **Recuperación y cierre D5**: un paso fallido dispara escalación (reactivo) o replan (deliberativo) (§6). Al vaciarse la lista reactiva tras completar todos los ítems, **D5** (`confirmCompletion`) puede aprobar el cierre sin volver al LLM de pendientes; si detecta que falta algo y `reconcileList` vació la lista por similitud, reabre hasta `MAX_REOPENS` (2) veces.
5. **Cierre**: `finalize` escribe el estado terminal una sola vez y, después, la respuesta final (§8).

**Arranque del servidor** (`server.tsx`): además de los servidores MCP, `warmUpModels` (`models/warmup.ts`) hace una consulta mínima al modelo de decisión y al generativo (sin bloquear el arranque; un fallo solo se registra) y cada consulta a Ollama lleva `keep_alive` (`modelKeepAlive`, por defecto `30m`; `-1` = sin límite). Así la primera tarea tras una pausa no paga la carga en frío. Con las variantes sin proyector de visión ([`../operacion/OLLAMA_MODELOS_TEXTO.md`](../operacion/OLLAMA_MODELOS_TEXTO.md)) los dos modelos quedan residentes en 8 GB y cambiar de uno a otro cuesta 20 a 80 ms en lugar de ~1 s.

### Mapa del flujo
Las flechas punteadas son los cierres de la tarea; todos pasan por `finalize` (§8). Los números de las cajas remiten a las secciones.

```mermaid
flowchart TD
    IN(["POST /process<br/>modo + instrucción"]) --> CTX["Crear contexto y lanzar runTask"]
    CTX --> MODE{"Modo"}

    MODE -->|reactive| D0["Hilo (continuation)<br/>y D0 (first_query) §2"]
    MODE -->|deliberative| PLAN["Plan inicial<br/>§3"]

    D0 -.->|chat ≥ 0,7| CLOSE
    D0 -->|single sin hilo| RS["Paso nuevo con<br/>solicitud literal"]
    D0 -->|multi o con hilo| PEND["Lista de pendientes<br/>(modelo generativo) §2"]

    PEND -->|vacía y canFinish| CLOSE
    PEND -->|primer pendiente| RS

    PLAN -->|inválido tras reintento| CLOSE
    PLAN --> CONF{"Confirmación<br/>del usuario"}
    CONF -->|pide cambios| PLAN
    CONF -->|rechaza sin instrucción| CLOSE
    CONF -->|acepta| DS["Siguiente paso vigente pendiente"]

    RS --> STEP
    DS --> STEP
    STEP[["runStep §4<br/>Decisión 1, runCall"]]

    STEP -->|completed| NEXT{"¿Terminó?"}
    NEXT -->|deliberativo: todos completed| CLOSE
    NEXT -->|reactivo: lista vacía<br/>y D5 ≥ 0,75| CLOSE
    NEXT -->|no / D5 duda| MODE2{"Modo"}
    MODE2 -->|reactive| PEND
    MODE2 -->|deliberative| DS

    STEP -->|failed| REC{"Recuperación §6"}
    REC -->|reactivo: reescritura del ítem| PEND
    REC -->|deliberativo: replan| PLAN2["Replan autónomo<br/>step_failure"]
    PLAN2 --> DS
    REC -.->|reescritura idéntica tras un reintento, ítem omitido o >6 fallos seguidos| CLOSE
    REC -.->|replans agotados| CLOSE

    STEP -.->|modelo o catálogo caído| CLOSE
    PEND -.->|modelo caído| CLOSE
    PEND -.->|tope de pasos| CLOSE

    CLOSE["finalize §8<br/>estado terminal una sola vez, luego respuesta"]
    CLOSE --> OUT(["completed, partial, failed o cancelled"])
```

### Dentro de un paso
`runStep` (§4) elige el destino y `runCall` (§5) recorre las fases de la llamada. Cada rama de error vuelve al inicio del paso con lo ocurrido a la vista del modelo, salvo las marcadas como cierre o como falla del paso.

```mermaid
flowchart TD
    A{"¿Tope de llamadas<br/>en el paso?"} -->|sí| QCAP["Una pregunta al usuario<br/>si no se hizo ya"] --> FAIL(["Paso failed"])
    A -->|no| D1["Decisión 1<br/>ruta"]
    D1 -->|sin opciones| FAIL
    D1 -->|ruta| C1

    subgraph CALL ["runCall"]
        direction TB
        C1["1 Descubrir herramientas<br/>(sin las vetadas por la lista negra)"] --> C2["2 Decisión 2: elegir herramienta"]
        C2 --> C3["3 Generar argumentos"]
        C3 --> C4["4 Argumentos propuestos<br/>(se ejecutan tal cual)"]
        C4 --> C5["5 Anti-bucle"]
        C5 --> C6{"6 Guard"}
        C6 -->|ALLOW o pide aprobación| C6A["6a Lista negra"] --> C6B["6b Pre-chequeo determinista"] --> C6C["6c allowedDirectories"] --> C7["7 Confirmación del usuario<br/>(rojo/obligatorio, !autoMode o ruta no resoluble)"]
        C7 --> C8["8 Decisión 3: revisar argumentos<br/>escrituras no confirmadas ni verdes"]
        C8 --> C9["9 Despacho a la herramienta"]
        C9 --> C10["10 Procesar resultado<br/>resumen y ref"]
        C10 --> C11{"11 Verificación §7:<br/>código, D4 y sondas ≥ 0,6"}
    end

    C11 -->|approved| DONE(["Paso completed"])

    C1 -.->|sin herramientas| FAIL
    C1 -.->|catálogo caído| CLOSE(["Cierre de la tarea"])
    C6 -->|DENY: tool_rejected| A
    C3 -->|args_invalid| R
    C5 -->|loop_blocked| A
    C8 -->|info_missing| Q["Pregunta, espera, hecho answer<br/>(una por paso)"] --> A
    C6A -->|tool_rejected| A
    C6B -->|args_invalid, info_missing| R
    C6C -->|tool_rejected| A
    C8 -->|args_invalid| R{"¿Segundo rechazo<br/>de la revisión?"}
    R -->|no| A
    R -->|sí| FAIL
    C7 -->|user_rejected| A
    C9 -->|exception, interrupted| A
    C11 -->|rejected| A
```

## 2. Modo Reactivo
Cada vuelta del bucle toma el primer ítem de la **lista de pendientes** y crea un paso nuevo, sin plan previo.

- **Hilo con la tarea anterior** (`engine/thread.ts`, `detectContinuation` en `engine/classify.ts`): `TaskManager` guarda en RAM la última tarea `completed` con respuesta del modelo (pedido y 500 caracteres de la respuesta) durante 10 minutos. Al empezar una tarea reactiva con tarea anterior vigente, una consulta `noul` al modelo de decisión (`follow`, etapa `continuation`) pregunta si el pedido nuevo depende de ella; con `CONTINUATION_APPROVE` (0,3; medido 28 de 28 seguimientos y 0 de 28 falsos) la tarea anterior entra al prompt de `pending` y de la respuesta final (bloque `PREVIOUS TASK`), a la generación de argumentos (líneas `previous request/answer` del bloque `MEMORY`) y es fuente del pre-chequeo. Con hilo, una acción no toma el atajo de D0: `pending` reescribe el pedido («guardalo…») con la tarea anterior a la vista. Sin tarea anterior vigente, sin `continuation` o con la consulta fallida: nada cambia.
- **D0, primera consulta** (`engine/classify.ts`, reglas en `engine/firstQuery.ts`): antes de la lista de pendientes, una consulta al modelo de decisión (`d3:2b`, unos 50 ms; etapa `first_query` en la traza) con dos preguntas sobre la solicitud (`kind`: `chat` / `single` / `multi`, y `multi`: `noul`, las dos con criterios; de `kind` solo se usa la probabilidad de `chat` y la decisión entre una acción y varias la toma `multi` con corte 0,5). Una `noul` devuelve la probabilidad del «sí» (0,5 es «no sé»); la continuación del hilo (`follow`) es la única `noul` de producción sin criterios. **Charla** (`chat` ≥ 0,7): la tarea cierra `completed` sin llamadas y la respuesta final contesta (se saltea `pending`). **Una acción**: la lista es la solicitud literal y el paso la recibe sin reescritura. **Varias acciones** (`multi` ≥ 0,5), o D0 no disponible (sin `firstQuery`, consulta fallida, tarea ya empezada): el flujo de siempre. Es una optimización, nunca una condición. Medido con `eval/datasets/D0/`: 31 de 35, ningún falso «charla».
- **Lista de pendientes**: una consulta aparte al modelo generativo (sin razonamiento extendido) devuelve la lista completa de lo que falta para cumplir la solicitud. Recibe la solicitud, la lista de la vuelta anterior, lo hecho (con argumentos y resumen del resultado), los últimos intentos fallidos con su motivo y la entrada del usuario. La lista vive solo en el bucle; en el contexto entra únicamente la instrucción del paso. **La mantiene el código** (`pendingList.ts`): el modelo la genera al empezar, el paso que termina bien quita su ítem sin consultar, y solo se vuelve a consultar al modelo tras un paso fallido (para reescribir el ítem) o al vaciarse la lista (para confirmar que no falta nada). `reconcileList` evita que el modelo vuelva a agregar ítems ya cumplidos y conserva los que venían detrás del reescrito. **Cierre con Decisión 5** (`engine/completion.ts`): cuando el último ítem termina bien (lista vacía, `canFinish() = completed`), antes de confirmar con el LLM se le hace una pregunta `noul` (`request_complete`) al modelo de decisión, con la misma vista de `forPending` y la lista vacía (solicitud y todo lo hecho). Si la probabilidad llega a `COMPLETION_APPROVE` (0,75: más estricto que `NOUL_APPROVE`, porque un falso «sí» cierra la tarea incompleta en silencio) la tarea cierra `completed` sin llamar al LLM de pendientes; si no, o si el servicio falla, se confirma con el LLM como antes.
- **Sin abandono de ítems**: un ítem nunca se abandona. Tras un paso fallido, `pending` reescribe el ítem y `ReactiveList.applyModelList` decide: una reescritura **distinta** (cambia el texto normalizado) es un intento nuevo y no hereda ningún conteo, porque Decisión trabaja con temperatura 0 (el mismo texto da siempre la misma respuesta; otro texto puede dar otra). La tarea cierra `no_alternatives` (`partial` si hubo efectos o llamadas aprobadas, `failed` si no) si la reescritura es **idéntica** (`sameNormalizedText`: ya se sabe que fallará; **excepción:** si el paso falló por errores de la herramienta, `tool_failed`, se permite UN reintento idéntico por ítem, `identical_retry`, porque el generador de argumentos ve el error anterior y puede corregirlos; el segundo cierra), si `pending` responde vacío (`done`) o solo ítems ya cumplidos, o si **omite el ítem fallido** y sigue con uno de los que venían detrás (`skips_failed_item`: esos ítems pueden depender del que falló; red de seguridad por parecido de palabras, que ante la duda cierra; la solución de fondo —que el modelo solo reescriba el ítem y el código conserve el orden— sigue pendiente). No hay tope de fallos por ítem: la racha la acota el tope de pasos fallidos seguidos. Si la reescritura sale idéntica, `pending` se vuelve a pedir una vez (`BUDGET.maxListRewriteRetries`) con la misma entrada y más temperatura (`priorRewrites`, `escalatedTemperature`) antes de cerrar. El cierre `no_alternatives` agrupa varias causas: el motor informa la que corresponde (`ClosingCause`: `identical_rewrite`, `skips_failed_item`, `no_replacement`, `empty_list_rejected`, `nothing_left`, `failure_streak`) al receptor de la traza, que la muestra en `summary.md`, `trace.json` e `index.jsonl` (`closeCause`); el contexto y `stopReason` no cambian.
- **Instrucción del paso**: el primer pendiente. Decisión 1, 2, 3 y 4 y la generación de argumentos ven esa instrucción, no la solicitud completa. **Excepción: Decisión 1 en reactivo** recibe también la línea `Request:` (la solicitud, recortada a `caps.routeRequest`), porque el primer pendiente suele perder lo que el usuario dijo sobre dónde o cómo hacerlo («ejecutá en la terminal: …»); su pregunta es «Where should this step run?» más la regla de seguir lo que el paso diga sobre dónde o cómo hacerlo.
- **Lista vacía**: significa que no queda nada por hacer y cierra la tarea según `canFinish`: `completed` si no hay llamadas o alguna está aprobada; `no_alternatives` si solo hubo rechazos del usuario. Tras un paso fallido con ítems pendientes, una respuesta vacía (`done`) se rechaza y cierra la tarea (`no_alternatives`) sin saltar a los ítems posteriores. Sin llamadas (primera vuelta) o con solo fallos, una lista vacía se consulta una vez más: si en la primera vuelta vuelve vacía se acepta (la solicitud no necesita herramientas); si solo hubo fallos, la instrucción pasa a ser la solicitud entera (que cierra si coincide exactamente con el ítem fallido).
- **Lista inválida**: un reintento y, si persiste, la tarea se cierra con `unrecoverable`.
- **Tope de pasos**: al llegar a `maxSteps` pasos (los fallidos cuentan) la tarea se cierra con `max_steps`.
- **Escalación**: un paso fallido es una escalación. `maxEscalations` (6) acota la racha de pasos fallidos **seguidos** en reactivo (sin un paso completado en el medio; al 7.º seguido cierra con `no_alternatives`). Un paso que termina bien reinicia la cuenta: una tarea larga que se recupera de fallos sueltos no se cierra por acumularlos.

## 3. Modo Deliberativo
1. **Plan inicial**: el modelo generativo propone pasos (hasta el tope), cada uno con instrucción, ruta y resultado esperado. Un plan inválido tras el reintento cierra la tarea con `unrecoverable`.
2. **Confirmación humana**: la tarea espera la decisión del usuario.
   - *Aceptar*: se ejecutan los pasos.
   - *Pedir cambios* (con instrucción): se genera un plan nuevo (`user_feedback`), sin tope de veces, y se vuelve a pedir confirmación. Si el plan nuevo resulta inválido, se conserva el vigente y se vuelve a preguntar.
   - *Rechazar sin instrucción*: la tarea se cancela.
3. **Ejecución**: se toma el paso vigente pendiente y se corre con su ruta fija. La tarea se completa cuando todos los pasos vigentes quedan `completed`.
4. **Replan autónomo**: un paso fallido genera un plan nuevo (`step_failure`) sin pedir confirmación, hasta `maxReplans` veces. Los pasos no completados pasan a `superseded` y se agregan los nuevos; los completados nunca se repiten. El tope de pasos del plan nuevo es `maxSteps` menos los ya completados. Agotados los replans, o si el replan es inválido, la tarea se cierra con `replans_exhausted`.

## 4. Un Paso (`runStep`)
El paso repite este ciclo hasta que termina:

1. **Topes del paso** (`engine/limits.ts`, un solo punto de control `checkStepLimits`, al inicio de cada vuelta): si el paso alcanzó algún tope, falla con su causa (`repeat_blocked`, `user_rejected`, `denied`, `review_rejected`, `verify_rejected`, `tool_failed` o `call_cap`, en ese orden de precedencia). Con los topes de ejecuciones (`maxCallsPerStep`) o de intentos (`maxAttemptsPerStep`), antes de fallar se le hace una pregunta al usuario, si todavía no se le hizo una en el paso; el paso falla igual y la respuesta queda a la vista de lo que siga (siguiente paso o replan). Una **ejecución** es una llamada que llegó a la herramienta; un **intento** es cualquier llamada registrada salvo `user_rejected` (incluye las bloqueadas y las de argumentos inválidos, que no gastan ejecuciones).
2. **Decisión 1**: en ambos modos. Ofrece las rutas con alguna herramienta utilizable (en deliberativo, solo la ruta del paso). Las rutas no se recortan por rechazos de la verificación: el paso lo acotan `maxVerifyRejectionsPerStep` y, tras fallar, la recuperación reescribe el ítem. La ruta cuyo último intento falló se marca en el prompt de D1. **En debate**: otro mecanismo para el reintento (cortar el paso tras un reintento fallido en lugar de quitar la opción). Si no queda ninguna opción, el paso falla (`no_tools`). Con una sola opción disponible, el modelo de decisión no se consulta.
3. **Llamada** (§5): si queda aprobada, el paso termina `completed`. Si el servidor deniega la herramienta (`denied`), el modelo ve el motivo y sigue, hasta `maxDeniedPerStep`. Una revisión que detecta `info_missing` hace una pregunta al usuario (una por paso): se genera con el modelo generativo, se espera la respuesta y se registra como hecho `answer_<paso>_<n>`. Una llamada bloqueada por el anti-bucle contra una llamada idéntica que la verificación ya aprobó da el paso por cumplido (`completed`: lo pedido ya está hecho); el segundo bloqueo del paso lo falla (`repeat_blocked`, `maxRepeatsPerStep`). El segundo rechazo del usuario en un paso también lo falla (`user_rejected`, `maxUserRejectionsPerStep`): la instrucción del usuario queda a la vista del reintento o del replan. Cualquier otro resultado (argumentos inválidos, referencias sin resolver, anti-bucle, revisión rechazada, rechazo del usuario o verificación rechazada) vuelve al inicio con lo ocurrido a la vista del modelo.
4. **Rechazos de la revisión**: al segundo `args_invalid` (el pre-chequeo y D3 lo producen; `tool_rejected` ya no se ofrece) en el mismo paso, el paso falla (`review_rejected`) y la recuperación del modo lo reencauza.

`ask_user` no es una opción de las decisiones: solo se pregunta en los dos casos de arriba (`info_missing` y tope de llamadas).

## 5. Una Llamada (`runCall`)
Fases en orden. Cada llamada se registra una sola vez, al terminar el intento, con su estado final.

| # | Fase | Qué ocurre si falla |
|---|---|---|
| 1 | **Descubrir** las herramientas del destino | Servidor o catálogo no disponible: se registra el error y la tarea se cierra (`unrecoverable`). Sin ninguna herramienta utilizable en ese momento, el paso falla (`no_tools`) |
| 2 | **Elegir herramienta** (Decisión 2). Solo se ofrecen las herramientas utilizables: las que dependen de un proceso activo o de una búsqueda iniciada aparecen solo mientras existan. Van en el orden del catálogo (`sortByCatalog`), no en el del descubrimiento del servidor | — |
| 3 | **Generar argumentos** (modelo generativo, conforme al esquema). El prompt incluye, además de `FAIL` (fallos del paso), la sección `LAST ERROR`: el último intento ejecutado de esa misma herramienta que falló (error de la herramienta o resultado rechazado por la verificación), de cualquier paso, con los argumentos que se probaron y lo que devolvió, para que no los repita y corrija solo la causa. No aparece si una llamada posterior de esa herramienta quedó aprobada ni si ese intento ya está en `FAIL`. `EFFECTS` (y el de la respuesta final y el del plan) muestra el resultado de cada llamada con sus saltos de línea y sin recorte (`effectEntry`): en una sola línea las tablas de salida de un comando llegaban aplastadas y el modelo cortaba o convertía mal las cifras. Se agrega aunque la escritura ya figure en `EFFECTS`; en ese caso `EFFECTS` la muestra en una línea (llamada y argumentos, `result: see LAST ERROR`), para no repetir el resultado. Para acotar el prompt en los reintentos, solo las 2 últimas llamadas de `EFFECTS` y de `FAIL` llevan el texto de su resultado (las anteriores, solo llamada y argumentos; ningún efecto se omite) y los fallos con la misma herramienta, estado y argumentos se juntan en una línea con `×N`. La temperatura sube con los intentos previos de la herramienta en el paso sin aprobar: 0,1 el primero, 0,3 el segundo, 0,5 desde el tercero | Salida inválida tras el reintento: `args_invalid` |
| 4 | **Argumentos propuestos**: los del modelo son los que se registran y ejecutan; no hay sustitución de referencias (las refs no están al alcance del modelo). El paso conserva su número para no renumerar los siguientes | — |
| 5 | **Anti-bucle** sobre la huella de los argumentos resueltos, con la política de repetición de la herramienta (ver «Anti-bucle» abajo). Antes de bloquear, si los argumentos salen idénticos a una llamada ya hecha, se vuelven a generar con más temperatura hasta `BUDGET.argsRegenerations` veces (sin registrar nada); solo si siguen iguales se bloquea | Repetición bloqueada: `loop_blocked` |
| 6 | **Guard** | `DENY`: no se ejecuta; queda `tool_rejected` con el motivo (en inglés) y el modelo prueba otro camino. La tarea no cierra: al tope `maxDeniedPerStep` (2: Guard, lista negra o servidor) falla el paso |
| 6a | **Lista negra** (`policy/blacklist.ts`): dos fuentes, y gana el nivel más grave. (1) Las **reglas de comando integradas** (`policy/commandRules.ts`, siempre activas): analizan el comando y la ruta juntos, en Windows y Linux (borrados, apagado, discos, usuarios, registro, procesos y servicios, git, paquetes, mover y escribir archivos, descargar y ejecutar). (2) Las entradas de `blacklist` en `jarvis-config.json`, por herramienta y con patrón opcional. Dos niveles: `blocked` (muy destructivo) y `sensitive` (riesgoso pero a veces legítimo). Solo escrituras; las lecturas nunca se miran. Una herramienta vetada entera no se ofrece en la Decisión 2. **Con `autoMode` apagado, cualquier coincidencia se pregunta al usuario** (paso 7). Con `autoMode` encendido: `blocked` se rechaza aquí; `sensitive` sigue a D3 con umbral estricto | `tool_rejected` (solo `blocked` en automático), con la razón escrita; el modelo sigue con otra herramienta u otros argumentos (no cierra la tarea, a diferencia de Guard) |
| 6b | **Pre-chequeo determinista** (código, sin modelo; `engine/precheck.ts`). Es un **registro de reglas** (`CALL_RULES`, `VALUE_RULES`, `SOURCE_RULES`; cada una con nombre, aplicabilidad y razón de rechazo; gana la primera que rechaza; agregar una validación es agregar una fila). Valores vacíos o `N/A`, marcadores de posición, rutas de otro usuario o de Linux, caracteres que Windows no admite en una ruta (y al escribir: comodines, nombres reservados como `CON`, segmentos que terminan en punto o espacio), URLs con un esquema que no es http(s), con credenciales o que no se pueden analizar, comandos que no existen en el sistema o con error de sintaxis (parser de PowerShell; también el texto interior de `powershell -Command "…"`, que además se rechaza por innecesario: el shell ya es PowerShell), **el destino de una escritura** (una ruta absoluta fuera de las carpetas del usuario que ni ella ni un ancestro aparece en el pedido o en lo ya hecho), y rutas de lectura y URLs que no aparecen en nada de lo que la tarea sabe. Las comprobaciones contra el disco solo corren con rutas absolutas y si la carpeta de inicio del entorno existe en esta PC. Ante la duda no rechaza | `args_invalid` o `info_missing`, con la razón escrita como resumen (llega a la línea FAIL del LLM de argumentos) |
| 6c | **`allowedDirectories`** (`engine/callAuthorize.ts` + `policy/allowedDirs.ts`): con carpetas configuradas, verifica con `realpathSync` toda ruta de los argumentos (y en `run_command`, su `cwd` y las rutas del AST de PowerShell) contra la lista blanca | Fuera de alcance: `tool_rejected`. Ruta o comando no resoluble: fuerza confirmación humana en la fase 7 |
| 7 | **Confirmación del usuario**, si Guard pidió aprobación y el modo automático (`autoMode`) está apagado, si con niveles activos es rojo (o amarillo sin `autoMode`), si la llamada coincidió con la lista negra (el motivo mostrado es el de la regla), o si `allowedDirectories` no pudo resolver una ruta, después del pre-chequeo (no se le pide aprobar lo que ya se sabe inválido). No se registra nada mientras se espera. **Si el usuario aprueba, la llamada se da por revisada: Decisión 3 no entra**. Excepción: un `run_command { pid, input }` cuyo `input` es exactamente lo que el usuario respondió en este paso a la pregunta de ESE proceso, y que todavía no se envió, no pide confirmación ni pasa por D3 (el texto ya lo escribió el usuario; cada respuesta autoriza un envío; no vale con una ruta sensible, con la lista negra ni con ruta no resoluble) | Rechazo: `user_rejected`, con la instrucción opcional del usuario |
| 8 | **Revisar argumentos**, con umbral (`REVIEW_APPROVE` = 0,6 en `engine/verify.ts`: aprueba solo si la probabilidad de `approved` llega a 0,6; si no, rechaza con la opción de rechazo más probable), solo en escrituras a las que no se les pidió confirmación (`kind: write` sin aprobación de Guard o con el modo automático encendido; las lecturas pasan por el pre-chequeo) (Decisión 3; opciones `approved`, `args_invalid` e `info_missing`: no hay `tool_rejected`, la herramienta la elige Decisión 2) | `args_invalid` (con un motivo fijo: el modelo de decisión solo elige la opción; los argumentos rechazados no se muestran en `FAIL`) o `info_missing`. Con el umbral estricto (regla `sensitive`), si habría pasado con el umbral normal: `tool_rejected` |
| 9 | **Despacho** a la herramienta, compitiendo contra la cancelación. El proveedor recibe `ToolCallOptions` (`tools/provider.ts`): la señal de cancelación, el plazo del manifiesto (`timeoutMs`), la tarea (`taskId`) y, si declara dependencias, un `ToolHost` (`tools/host.ts`) que solo deja llamar a lo declarado y deja cada sub-llamada en la traza. `run_command` lanza PowerShell con la salida en UTF-8 (`src/tools/terminal/`); el contexto y la traza guardan el comando tal cual | Excepción: `exception`. Cancelación: `interrupted`, y un resultado tardío se descarta |
| 10 | **Procesar el resultado**: estado, resumen acotado y, si el resumen no contiene todo (`truncated`), el texto completo va a una ref en disco, solo para depurar y para el pre-chequeo (el modelo no la ve) | — |
| 11 | **Verificar** (Decisión 4, §7) | Rechazada: vuelve al paso con el motivo |

### Anti-bucle (`ctx/derive.ts`, `isRepeat`)
Compara la llamada propuesta (herramienta y huella de los argumentos resueltos) con la llamada **ejecutada** idéntica más reciente de la tarea; las `loop_blocked` no dejan rastro. Primero el orden: una lectura idéntica se bloquea salvo que haya habido una escritura exitosa en el medio, una escritura idéntica salvo una lectura ejecutada en el medio, y una respuesta del usuario habilita repetir ambas. Después, solo para **lecturas**, lo ocurrido con la anterior decide:

| La lectura anterior… | Repetirla |
|---|---|
| fue **aprobada** por la verificación | se bloquea en toda la tarea (el dato ya está a la vista; repetirla cierra el paso como cumplido) |
| fue **rechazada** por la verificación (`ok` pero no sirvió) | se bloquea dentro de su paso y en pasos con el **mismo criterio** (misma instrucción y mismo esperado: el reactivo reintenta un ítem con un paso nuevo); se permite en un paso con otro criterio |
| falló por algo **pasajero** (`tool_error`, `exception`, `interrupted`) | se permite **un** reintento idéntico por paso; en otro paso, siempre |
| terminó en `no_data` o `not_found` | `strict`: se bloquea (no cambiará sola); `retry_failed`: un reintento por paso |
| fue `denied` por el servidor | se bloquea |

**Llamadas `info_missing`:** una llamada rechazada porque a los argumentos les falta un dato (`info_missing`, con huella) también cuenta como la idéntica anterior, para lecturas y escrituras y con cualquier política salvo `allow` (`isInfoMissing`). Su veredicto es función de los argumentos y de lo que la tarea sabe (pre-chequeo determinista, D3 con temperatura 0), así que repetirla no puede cambiarlo; se permite repetir solo si desde entonces entró algo nuevo (una respuesta del usuario, un efecto o una lectura ejecutada: lo leído es fuente del pre-chequeo). Es el único rechazo previo al despacho sin un tope propio (`args_invalid` tiene `maxReviewRejectionsPerStep`; `tool_rejected` y `denied`, `maxDeniedPerStep`), por eso es el único que se agrega. Antes, 8 llamadas idénticas con `oldText` vacío no activaban nada y solo las acotaba `maxAttemptsPerStep`; ahora la segunda se regenera con más temperatura, la tercera se bloquea y el paso falla con `repeat_blocked` tras dos bloqueos.

Una escritura idéntica no se relaja (pudo dejar cambios parciales), salvo con la política `rerun`: `run_command` la declara para comandos de comprobación o compilación que `policy/rerun.ts` reconoce (`npm test`, `dotnet build`), y entonces se repite si hubo un efecto en el medio. La política sale del catálogo (`repeat` de cada herramienta): `strict` (por defecto), `retry_failed` (`web_search` y las internas de Free Search `search`, `read_doc` y `fetch`: su resultado puede cambiar entre dos llamadas iguales) y `allow` (`run_command`, que repite los mismos argumentos al esperar más salida de un `pid`, y el sondeo `get_more_search_results`).

### Aprobación por niveles
La aprobación de las escrituras la decide el código por nivel (`policy/tiers.ts`), **siempre activa**. `autoMode` es el único switch: decide quién se encarga del amarillo (el usuario o D3).

| Nivel | Qué es | Con `autoMode` | Decisión 3 |
|---|---|---|---|
| **Verde** | Solo lectura o lo que no necesita aprobación; en escrituras: reversible y sin sobrescribir dentro de las carpetas del usuario (crear una carpeta, escribir un archivo que no existe con la carpeta contenedora existente, mover a un destino que no existe) | No pide al usuario | No (la poscondición se comprueba en el disco, §7) |
| **Amarillo** | Agregar a un archivo (`mode: append`), escribir fuera de las carpetas del usuario, rutas relativas o sin ruta, herramientas del catálogo sin clasificar | No pide al usuario | Sí, con umbral estricto (`BUDGET.sensitiveApprove`). Si D3 no aprueba, sigue el flujo de siempre (`tool_rejected` o `args_invalid`/`info_missing`) |
| **Rojo** | Sobrescribir un archivo que existe, pisar un destino, `run_command` que modifica, `stop_process`, herramienta no catalogada, lo obligatorio de Guard (ruta o dato sensible), toda coincidencia de la lista negra y lo que `allowedDirectories` no puede resolver | **Siempre el usuario**, con `autoMode` o sin él | No (la aprobación es la revisión) |

Las lecturas no pasan por niveles ni por D3. `DENY` de Guard, `blocked` de la lista negra y el pre-chequeo siguen actuando antes y igual.

**Con `autoMode` apagado:** verde pasa sin pedir; amarillo y rojo piden confirmación al usuario (su aprobación sustituye a D3). **Aprobar una vez / siempre en esta tarea:** el diálogo ofrece las dos (UI y Telegram). «Siempre» vive solo en la RAM de la tarea, con clave herramienta + comando normalizado o ruta normalizada (`policy/approvalKey.ts`); lo obligatorio de Guard, la lista negra y lo no resoluble para `allowedDirectories` solo admiten «una vez». **Tras un rechazo del usuario** no se repite la misma pregunta en esa tarea (la llamada queda `user_rejected`). No hay lista de permitidos persistente.

**Rutas relativas en los niveles:** las herramientas nativas de archivos solo aceptan rutas absolutas o los alias `home`, `desktop`, `documents` y `downloads`; una ruta relativa o con un marcador sin resolver no se puede clasificar y queda en amarillo.

**Opciones experimentales (apagadas por defecto, en `jarvis-config.json`):** `reviewFullView` (D3 recibe también lecturas recientes y entorno), `reviewReads` (las lecturas también pasan por D3) y `completionCoverageGuard` (D5 no cierra si el pedido nombra un archivo que ninguna llamada menciona). Ver [`../pendientes/PENDIENTES_EVAL.md`](../pendientes/PENDIENTES_EVAL.md) §1 y §3.

### Modo automático (`autoMode`)
Se lee en cada llamada (`deps.autoMode()`, `callRunner.ts`) y cambia solo dos fases de §5; el resto del flujo es igual. Una **ruta sensible** (`policy/sensitivePaths.ts`) pide confirmación obligatoria también con `autoMode` (`GuardDecision.mandatory`).

| Fase | `autoMode` apagado | `autoMode` encendido |
|---|---|---|
| 7 Confirmación del usuario | Si Guard pide aprobación (toda escritura o comando del catálogo: `write_file`, `edit_file`, `move_file`, `delete_file`, `download_file`, `power`, `run_command` y el resto de las que modifican; salvo un `run_command` que `policy/readOnly.ts` demuestra de solo lectura, o que solo espera más salida de un `pid`). Además, `policy/egress.ts` exige confirmación obligatoria, también con `autoMode`, si la consulta de `web_search` lleva claves, tokens o rutas del usuario, la tarea espera la decisión | No se pide para herramientas del catálogo. Una herramienta no catalogada sigue pidiéndola |
| 6a Lista negra | Toda coincidencia (`blocked` o `sensitive`) se pregunta al usuario | `blocked` se rechaza (`tool_rejected`); `sensitive` pasa a D3 con umbral estricto |
| 8 Decisión 3 | Solo corre si no hubo confirmación (en la práctica, nunca para esas herramientas) | Corre en toda escritura o comando del catálogo, con el umbral `REVIEW_APPROVE` (0,6); si coincidió con una regla `sensitive`, con el umbral estricto `sensitiveApprove` (0,65) |

No cambian: Guard (`DENY` rechaza la llamada sin cerrar la tarea, regla B de carpetas protegidas, herramienta no catalogada → aprobación), la lista negra (6a), el pre-chequeo (6b), la verificación (D4) ni las lecturas (nunca pasan por D3). Con `autoMode` encendido la última barrera antes de ejecutar una escritura es D3, un modelo de 2B; D4 actúa después de ejecutar y no deshace nada.

Cobertura real de esas barreras (revisada en el código):
- Guard deniega la llamada con los patrones `DENY` (`rm -rf /…`, `mkfs`, `format c:`, `/etc/shadow`, `system32/drivers`) y con el nivel `guard` de `commandRules.ts` (discos y raíz del sistema: `Format-Volume`, `diskpart`, borrar una raíz de unidad o `C:\Windows`, `dd` a un dispositivo, fork bomb), en cualquier modo: no se ejecuta, queda como `tool_rejected` (no cierra la tarea) y al tope `maxDeniedPerStep` (2) falla el paso.
- Las reglas integradas de `commandRules.ts` (siempre activas, aunque `blacklist` esté vacía) cubren los comandos destructivos y de administración de Windows y Linux: `Remove-Item -Recurse` sobre carpetas críticas o de usuario, `Stop-Computer`/`Restart-Computer`, `reg delete`, `Set-ExecutionPolicy`, cuentas de usuario, `taskkill`, servicios, `git reset --hard`/`push --force`, instalaciones, `Set-Content` y redirecciones. Desde la v0.6.0 también: borrar `Documents`, `Desktop`, `Downloads` u otra carpeta personal entera o todo su contenido (`blocked`), y como `sensitive` los cambios de Defender, firewall, red y energía (`Set-MpPreference`, `netsh advfirewall`, `Set-Service`, `powercfg`), las descargas a disco (`Invoke-WebRequest -OutFile`, `curl -o`, `certutil`, `bitsadmin`) y los lanzadores indirectos (`mshta`, `rundll32`), las tareas programadas y la ejecución remota (`Register-ScheduledTask`, `Invoke-Command`, `Enable-PSRemoting`), la elevación (`Start-Process -Verb RunAs`), el borrado de registros (`wevtutil cl`, `Clear-EventLog`, `Clear-RecycleBin`), WMI/CIM (`Remove-WmiObject`, `Invoke-CimMethod`) y las llamadas .NET estáticas a archivos (`[IO.File]::Delete`, `[IO.Directory]::Delete`). Resuelven alias, `cmd /c`, `powershell -Command`/`-EncodedCommand` y variables como `$env:USERPROFILE`. **Límites**: no es una barrera contra un atacante sino contra el error de un modelo chico; no resuelve variables definidas por el mismo comando, rutas que vienen de una tubería ni comandos armados por concatenación, y de .NET solo reconoce las llamadas estáticas a `[IO.File]`/`[IO.Directory]` (no, por ejemplo, `(Get-Item x).Delete()`).
- `blacklist` (config) viene vacía: solo agrega las entradas propias del usuario.
- `run_command` es una escritura por catálogo, pero un comando nuevo que `policy/readOnly.ts` demuestra de solo lectura (cada segmento de una lista cerrada de cmdlets de consulta, sin redirecciones, llamadas, subexpresiones, métodos ni variables, y sin que lo marque ninguna regla de comando) se registra como `read`: su salida va a DATA, no pide confirmación y no pasa por D3. Todo lo que no reconoce sigue como `write` (fail-closed). Continuar un proceso (`{ pid }`) sin `input` solo espera más salida y es una lectura; con `input` (la respuesta a un proceso que esperaba entrada) es una escritura.

## 6. Recuperación y Dudas
- **Reactivo**: tras un paso fallido, la lista de pendientes se regenera viendo los fallos con sus argumentos y puede reescribir la instrucción. Decisión 1 y 2 ven solo los intentos del paso actual (la línea de cada uno y, solo si explica el fallo —`tool_error`, `exception`, `args_invalid`, `info_missing`, `tool_rejected`, `user_rejected`—, su resumen recortado a `caps.attemptSummary`; el resultado leído de una llamada que la verificación rechazó no se repite); los de pasos anteriores los ve la lista. Una herramienta cuya llamada se bloqueó por repetición sigue ofrecida: el anti-bucle solo bloquea la llamada idéntica (misma herramienta y huella de argumentos) y compara contra toda la tarea; dos bloqueos en el paso lo fallan (`repeat_blocked`).
- **Deliberativo**: replan autónomo (§3).
- **Modo sombra (solo reactivo, `engine/recoveryShadow.ts`)**: tras cada paso fallido, justo antes de reescribir el ítem, se calcula qué haría la etapa `recovery` (`close`, `rewrite_item` o `replan`): primero las reglas de `recoveryRules.ts` (causa de rechazo, prerrequisito que falta, parada dura) y, si no deciden, una consulta al modelo de decisión. El resultado se registra en la traza (evento de etapa `recovery`) y **no se usa**: no cambia la lista, los contadores, el contexto ni el cierre. Con `recoveryShadow` en `true` (por defecto) agrega una consulta a Decisión por fallo cuando las reglas no deciden. Detalle y mediciones en `eval/GUIA_DECISION.md` §5.
- **Información faltante**: la revisión detecta `info_missing`, la llamada se registra con ese estado y se pregunta al usuario, una vez por paso. También se pregunta antes de fallar por tope de llamadas.
- **Pregunta de atasco** (`askStuck`, `engine/ask.ts`; solo reactivo): si un paso falla por `repeat_blocked` o `call_cap` (`isStall`) y su última llamada que no fue una repetición bloqueada quedó `info_missing` (`stalledOnMissingInfo`: falta un dato que ningún otro intento ni reescritura del ítem va a producir), la tarea **se pausa** y le pregunta al usuario cómo seguir, en vez de pasar directo a la reescritura del ítem. El texto lo arma el código, sin modelo (qué se intentaba, cuántos intentos y el último motivo; el usuario puede darle lo que falta, indicar otra forma o cancelar la tarea) y la espera sale con origen `engine` (`QuestionSource`). La respuesta es un hecho `answer_*` más: `pending` la recibe como entrada del usuario, el anti-bucle la cuenta como algo nuevo y la lista admite UN reintento del ítem tal cual (`failHead(cause, userAnswered)`: la tarea ya no sabe lo mismo), sin gastar el reintento por `tool_failed`. No se pregunta si el usuario ya respondió después de la última llamada del paso (`answeredSinceLastCall`: la pregunta previa al tope de llamadas) ni más de `BUDGET.maxStuckQuestionsPerTask` (1) veces por tarea; cancelar la espera cancela la tarea. Los demás atascos (una lectura rechazada que se repite, errores pasajeros) traen información para reescribir el ítem y siguen la recuperación de siempre. Si la respuesta no destraba el paso, lo que sigue es el límite del modelo: la lista cierra `no_alternatives` por los caminos de siempre.
- **Seguridad**: una denegación de Guard no cierra la tarea: queda `tool_rejected` y el modelo prueba otro camino (si insiste y agota `maxDeniedPerStep`, falla el paso y se activa la recuperación del modo). Un rechazo del usuario sobre una operación no cierra la tarea: queda como `user_rejected` y el flujo continúa.

## 7. Verificación del Resultado
Decisión 4 evalúa las preguntas `noul` de la tabla `VERIFY_CHECKS` (`contracts.ts`) sobre cada llamada ejecutada: `ok` (¿la llamada tuvo éxito y trajo datos utilizables?) y `cumple` (¿el resultado satisface la instrucción del paso?). El criterio es siempre el paso: en reactivo, el primer pendiente.

- Aprueba solo si pasan todas, cada una desde su propio corte (`VERIFY_APPROVE` en `engine/verify.ts`, `verdictOf`): `ok` desde 0,3 (`OK_APPROVE`) y `cumple` desde 0,6 (`NOUL_APPROVE`). `ok` separa casi sin errores y con 0,6 rechazaba resultados buenos; `cumple` tiene una zona del medio (0,2 a 0,9) donde el modelo acierta como una moneda y mover su corte solo cambia qué error se comete.
- La razón es la de la primera pregunta que falla, en el orden de la tabla: si falla `ok`, `no_usable_data`; si falla solo `cumple`, `not_accomplished`.
- **Primero el código (N5, 2026-11-14):** antes de consultar a Decisión 4 (`verifyCall`, `engine/postcondition.ts`): (a) `tool_error`, `exception` y `no_data` se rechazan sin modelo; (b) una **escritura del catálogo** con estado `ok` se comprueba en el disco: `create_folder` → la carpeta existe, `move_file` → el origen ya no está y el destino sí (en lote), `write_file` → el archivo existe y no está vacío si se pidió texto, y lo mismo para `edit_file`, `copy_file`, `delete_file`, `archive_files`, `convert_file` y `download_file` con destino explícito; las que no dejan nada en el disco (`run_command`, `stop_process`, `pc_settings`, `power`, `open_on_screen`, `clipboard`, `play_media`, `media_control`) las decide el modelo; cumplida, pasa por las **sondas** de la herramienta (ver abajo); no cumplida se rechaza (`not_accomplished`) sin modelo; una ruta relativa o una herramienta distinta no se comprueban y decide el modelo; (c) en una **lectura determinista con contenido** (`list_folder`, `read_file`, `system_info`, estado `ok`, resumen no vacío ni «Directorio vacío.») la pregunta `ok` la responde el código (`VerifyDecisionInput.known`) y al modelo solo se le hace `cumple`. Con D4 aplicada así a los datasets `d4/` del laboratorio: 141/184 → 145/184, 0 regresiones. Búsquedas y salida de comandos siguen con ambas preguntas.
- **Sondas por herramienta (2026-11-14, `tools/probes.ts` + `engine/probes.ts`):** el `cumple` genérico de D4 no ve los fallos que son una incoherencia entre lo pedido y un argumento de la llamada, ni una propiedad que la herramienta no devuelve. Cada herramienta puede declarar sus sondas en el catálogo (`probes` en `tools/manifest.ts`; `probesOf`); hoy ninguna lo hace, y el mecanismo queda listo para cuando una herramienta lo necesite. Aplican por herramienta y tipo de archivo, nunca por palabras del pedido. **Criterio:** a diferencia de D4 (que juzga contra el paso), en reactivo las sondas comparan contra la solicitud completa (`probeCallOf`, `engine/probes.ts`), porque lo que verifican —lugar, posición, alcance— suele estar en lo que dijo el usuario y no en el primer pendiente; en deliberativo, contra la instrucción del paso. Tras un veredicto base aprobado (postcondición cumplida, lectura conocida o `cumple`), `runProbes` hace las consultas `noul` en orden (`Decision.probe`, etapa `probe`): una consulta con compuerta por debajo de 0,6 deja la sonda sin aplicar; en las demás el valor de «bien» (o su complemento con `badWhenTrue`) debe llegar al umbral de la sonda (0,6): **dudar es rechazar**. La primera que falla rechaza la llamada con su motivo cerrado (`wrong_place`, `wrong_position`, `wrong_scope`, `wrong_item`, `missing_attribute`), cuyo texto fijo (`REASON_NOTES`) llega a `FAIL` del generador; el paso reintenta y `maxVerifyRejectionsPerStep` (2) lo corta. Medido con criterios y casos parecidos a producción (`eval/exp/probe_eval.ts`, 52 casos): 0 buenas rechazadas y 30 de 34 malas rechazadas a 0,6 ([`../evaluacion/analisis/PREGUNTAS_DECISION.md`](../evaluacion/analisis/PREGUNTAS_DECISION.md)). Lo que una escritura rechazada por `wrong_place` dejó en el disco se avisa por código en la respuesta final (`renderPlaceNote`, con y sin modelo): «Quedó escrito en X… no coincide con el lugar que pediste»; no se mueve ni se borra nada.
- **Cierre con Decisión 5 segura de que falta algo (2026-11-14):** si la probabilidad de `request_complete` es menor que `COMPLETION_INCOMPLETE_BELOW` (0,25) y la lista de pendientes que propone el modelo queda vacía solo porque `reconcileList` la descartó por parecerse a un ítem ya cumplido (p. ej. un ítem compuesto «crear la carpeta y luego el archivo» del que solo se hizo la primera parte), la tarea no cierra: se ejecutan los ítems propuestos que no repiten el texto exacto de uno ya cumplido, hasta 2 veces por tarea (`runReactive`). Visto en una traza real del 14/11: la tarea terminó `completed` sin crear el archivo.
- **Tope por rechazos de D4 (2026-11-14):** `maxVerifyRejectionsPerStep` = 2. Con dos llamadas rechazadas por la verificación en el mismo paso, el paso falla con `verify_rejected` y la recuperación del modo reescribe el ítem (reactivo: `pending` → D1) o replanifica (deliberativo). Un solo reintento por paso. **No cuenta los errores de la herramienta** (`tool_error` y `exception`): esos tienen sus propios topes y fallan el paso con `tool_failed`. `maxToolErrorsPerStep` = 3 (dos reintentos), pero el tercer intento solo existe si el error **cambió**: si la herramienta devuelve el **mismo error** dos veces seguidas (`maxSameToolErrorsPerStep` = 2; mismo texto sin contar `pid` ni duración, `toolErrorSignature`), el paso falla sin gastar un tercer intento, porque repetirlo no cambiará la respuesta. Los contadores son independientes: un error de herramienta y un resultado rechazado en el mismo paso no se suman (acotado por `maxCallsPerStep` y `maxAttemptsPerStep`).
- `tool_error` y `exception` se rechazan sin consultar al modelo. `interrupted`, `waiting_input` y `denied` no se verifican y quedan sin veredicto. Con `waiting_input` (un proceso de `run_command` que pide una respuesta) el bucle de paso pregunta al usuario con `askUser`, con el prompt del proceso como pregunta (sin modelo), y sigue: la respuesta vuelve en la llamada siguiente. La respuesta se guarda en `answer_<paso>_<n>_p<pid>`: la clave ata la respuesta al proceso que preguntó (los modelos ven el texto, nunca la clave). Las preguntas de procesos tienen su propio tope (`maxProcessPromptsPerStep`, 3) y no gastan la del modelo (`maxQuestionsPerStep`, 1); se distinguen por esa clave.
- Una respuesta inválida del **modelo generativo** se repite una vez (`BUDGET.invalidResponseRetries`); `queryModel` no repite una consulta por salida inválida: el modelo generativo ya reintenta dentro de `models/qwen.ts` (`BUDGET.invalidResponseRetries`) y el de decisión es determinista (repetir da lo mismo). Ante fallo persistente, quien llama decide (en decisión, el servicio se considera no disponible).
- **Argumentos: la solicitud original (2026-11-14, solo reactivo).** La vista de argumentos lleva además una línea `REQUEST:` (la solicitud completa, recortada a `caps.routeRequest`) antes de `TASK:`, salvo que sea igual al paso. El primer pendiente puede perder el valor exacto que el usuario dio. En los datasets de argumentos del laboratorio (3 repeticiones, junto con el cambio del pre-chequeo): 309/345 → 323/345, ningún dataset empeoró.
- **Argumentos: memoria y reglas de comando.** Las reglas de PowerShell y la línea del sistema operativo van solo si la herramienta recibe `command` (`ARGUMENTS_VIEW.buildSystemPrompt`). Si hay hechos guardados del usuario (`data/memory.json`, `src/memory/index.ts`: pares `clave → valor` escritos a mano) cuya clave aparece completa en el pedido o en el paso (por prefijo de 5 letras, hasta 3), el prompt agrega el bloque `MEMORY`; sin coincidencia no hay bloque. Los valores de esos hechos también son fuente del pre-chequeo (`collectSources(ctx, extra)`): sin eso, una ruta que viene de un hecho se rechazaría como inventada.
- **Memoria por tarea de las decisiones** (`memoizeDecision`, `engine/env.ts`): una misma entrada de D0 a D5 dentro de una tarea devuelve la misma respuesta sin volver a consultar al modelo; un fallo no se guarda. Las consultas de decisión no se repiten por respuesta inválida (el decisor es determinista).
- **Llamadas previas (`recent`)**: `forVerify` entrega además las llamadas aprobadas anteriores a la evaluada, completas (argumentos y resumen), en ambos modos (`VerifyView.previous`). `verifyInput` (`engine/adapters.ts`) se queda con las últimas `caps.lastReads` (3) como `VerifyDecisionInput.recent`. `buildResultVerification` (`models/prompts.ts`) **ya no lo agrega al prompt** (Frente 2, DN-2.2: sin el bloque `Previous approved calls` mejoró 3 casos y empeoró 1, con menos tokens); `forVerify` y `verifyInput` siguen calculándolo.

### Estado de lo escrito y libro de requisitos
Dos piezas del cierre del reactivo que miran el **resultado** y no solo el registro de llamadas:

- **Artefactos observados** (`engine/artifacts.ts`, sin modelo). Tras una escritura exitosa, el código mira las rutas que la llamada tocó (`pathValuesOf`: sirve a toda herramienta con argumentos de ruta) y guarda el estado real como un hecho `artifact_<huella>`: ruta, tamaño y esbozo (encabezados con su primera línea, repeticiones contadas `×4`; sin encabezados, comienzo y final). Llega a todos los modelos por `ENV`, así un archivo con secciones repetidas o con una sección de relleno se ve. No se observa nada de lo obligatorio de Guard.
- **Cierre sin Decisión 5 por cobertura de la lista** (`engine/completion.ts`, `LIST_COVERAGE_CLOSE` = 0,99, config `closeByListCoverage`, encendida por defecto). Con una lista de varios ítems armada por el modelo, `shadowCoverage` guarda en `env.state.listCoverage` cuánto cubre la lista lo que pide la solicitud. Si al vaciarse la lista la cobertura es de al menos 0,99 y ningún paso falló (`ctx.escalations() === 0`: la lista medida es la que se cumplió), la tarea cierra `completed` sin consultar a Decisión 5 ni al LLM (causa `list_covered` en la traza); el libro de requisitos sigue mandando antes y puede reabrir la lista. Por debajo del corte, con un paso fallido en el medio, con una lista de una sola acción (la solicitud literal) o con el interruptor apagado, decide Decisión 5 como siempre. Razón: cada ítem ya pasó la verificación de su paso (D4) y D5 con todo lo hecho junto daba 0,28 a 0,46 con el pedido cumplido. El corte se midió con 417 listas de verdad conocida (`eval/exp/list_coverage.ts`): con 0,99 acepta 7 % de las listas a las que les falta una parte y manda a D5 el 28 % de las completas; con 0,75 a 0,80 aceptaría 60 % de las incompletas.
- **Libro de requisitos** (`engine/requirements.ts`). Los requisitos son la primera lista de pendientes (solo con varios ítems). Al cierre, además de Decisión 5, una consulta `checkRequirements` pregunta por cada requisito en los tres formatos, con una consulta por tipo de evidencia (el servidor repite el estado por cada pregunta): `choice` (¿pide buscar información o es una acción?, sobre la solicitud), `noul` (¿las lecturas traen información real?, sobre las lecturas) y `score` de cinco niveles (¿cuánto llegó al entregable?, sobre las secciones del archivo). Un requisito de información sin datos vuelve a buscarse; con datos y sin volcar al archivo, se agrega al archivo; una acción no se juzga. Los pasos salen de una plantilla, entran a la lista sin pasar por el modelo de pendientes y cuentan contra `MAX_REOPENS`. Solo suma exigencia: si el modelo falla, rige Decisión 5. Se puede probar con una traza: `scripts/validate/probe_requirements.ts`.

### Dependencias entre ítems de la lista
Cuando un ítem falla y el modelo de pendientes devuelve la lista sin él, siguiendo con los de atrás (`skips_failed_item`), el código ya no cierra la tarea por parecido de palabras (`engine/dependencies.ts`). Una consulta `noul` por ítem de atrás pregunta si necesita el resultado del fallido (medido con d3:2b: independientes entre 0,00 y 0,06, dependientes entre 0,98 y 1,00). Los independientes siguen y el fallido se **difiere** detrás de ellos, una sola vez por ítem (`ReactiveList.deferFailed`); los que lo necesitan quedan detrás de él, y el código conserva el orden. Si el ítem vuelve a fallar, o todos los de atrás dependen de él, o no hay veredicto, se cierra como antes (`partial` si algo se logró). Así un ítem imposible (por ejemplo, un archivo en una carpeta protegida) no se lleva puesto el resto del pedido.

### Lecturas que ve cada paso
El generador de argumentos y la revisión (D3) mostraban solo las últimas 3 lecturas aprobadas (`BUDGET.caps.lastReads`), con o sin relación con el paso: en una tarea con más lecturas, las viejas desaparecían aunque el paso dependiera de ellas. Ahora (`engine/readSelection.ts`), cuando hay más lecturas que las que caben, una consulta `noul` por lectura (etapa `reads`, «¿trae información que este paso necesita?», medida con d3:2b: la propia da 0,98 a 1,00 y las demás 0,01 a 0,55) elige las relevantes (desde 0,5) y la vista las muestra completando con las más recientes hasta el tamaño de siempre (`PreparedCall.readIds` → opción `readIds` de las vistas). Con 3 lecturas o menos no se consulta; si la consulta falla, rige la ventana de siempre. Cuando la elección difiere de la ventana por recencia, el motor lo avisa en el log (`lecturas para «…»: c5, c7, c9`), y la consulta queda en la traza (etapa `reads`).

Excepción: una herramienta que escribe un texto compuesto con lo leído (`composesFromReads` en el catálogo: `write_file` y `edit_file`) ve **todas** las lecturas de la tarea, hasta `BUDGET.caps.readsForContent` (8) y sin la consulta de relevancia (`allReadIds`). El paso que redacta dice «toda la información recopilada» sin nombrar temas, y la elección por relevancia daba 0,01 a 0,14 a las cuatro búsquedas del viaje a Mendoza: la de pasajes (la más vieja) quedaba fuera de la ventana de 3 y el archivo salía con «Pasajes (No disponible en fuentes)». Con todas las lecturas, 8 de 8 corridas incluyen el dato (con la ventana de 3, 0 de 8), y la vista crece unos 470 caracteres (`eval/exp/write_reads.ts`).

### Cobertura de la primera lista (modo sombra)
El modelo generativo a veces junta varias partes del pedido en un ítem y pierde una («crea un md y recopila la información» → «crear un md con información», sin ningún paso que busque; el contenido sale de la imaginación del modelo y la respuesta dice que se recopiló). Con la primera lista ya aceptada, `engine/coverageShadow.ts` le pregunta a Decisión si la lista cubre todo lo que pide el pedido (`covers`, una `noul`) y **solo registra**: etapa `coverage` en la traza y un aviso en el log si baja de `COVERAGE_LOW` (0,9). No cambia la lista, los contadores ni el cierre, no lanza y no pausa. Medido a mano con 7 listas reales: incompletas 0,33 y 0,75, completas 0,97 a 1,00. Se dejará decidir cuando las trazas confirmen el corte (la corrección prevista: repreguntar una vez al modelo de pendientes y fusionar en código, conservando los ítems originales). No corre cuando la lista es la solicitud literal (una sola acción).

## 8. Cierre y Respuesta Final
`finalize` escribe el estado terminal una sola vez y después la respuesta (`result`), con su origen:

- **`cancelled`**: siempre respuesta de respaldo, sin modelo.
- **Modelo generativo caído** (un fallo anterior ya lo marcó): respuesta de respaldo directa, sin consultarlo.
- **Resto de los cierres**: el modelo generativo redacta la respuesta con la vista final. Si la vista no entra en su reserva, o el modelo falla por cualquier causa, se entrega la respuesta de respaldo.

Si la tarea no dejó cambios en la computadora y el pedido no pregunta por cambios, el código quita de la respuesta la frase de relleno «No se realizaron cambios en el sistema» (`engine/finalClean.ts`; cambiar la regla del prompt también lo lograba, pero bajaba el acierto de los datasets de `final`).

Cuando la tarea termina `partial` o `failed`, la respuesta del modelo va precedida de un **encabezado fijo** escrito por el código (`renderStatusNote`: estado, qué no se logró y cambios hechos en la computadora). El bloque `EFFECTS` dice "none" de forma explícita si no hubo cambios, y el prompt aclara que `read`/`write` junto a una herramienta es su tipo, no lo que hizo. Un `loop_blocked` muestra al modelo de argumentos los argumentos bloqueados y el mensaje pide cambiarlos; un rechazo con razón escrita oculta los argumentos.

La respuesta de respaldo es texto fijo, sin modelo: estado de la tarea, motivo de detención, fallos, cambios aplicados al entorno y últimas acciones. Su origen (`model` o `fallback`) queda registrado. El estado terminal nunca depende de cómo se redactó la respuesta.

**Después de la respuesta** (`runTask`): `DiscoveryEngine.notifyTaskEnd` avisa a cada proveedor cómo terminó la tarea (`completed`, `failed` o `cancelled`). Con `failed` o `cancelled`, `run_command` corta el árbol de los procesos que la tarea dejó corriendo; con `completed` los deja (pudo ser lo pedido). Luego `TaskManager` escribe la traza en segundo plano (la captura es inmediata; la escritura y la compresión son asíncronas y no bloquean el servidor).

**Cierre del servidor** (`server.tsx`): se cancelan las tareas, `TaskManager.drain` espera hasta 3 s a que cierren sus procesos y escriban su traza, y recién entonces se apagan los servidores MCP (el apagado total tiene un tope de 5 s).

## 9. Estados y Transiciones

| Estado | Condición |
|---|---|
| `running` | La tarea está en curso, incluidas las esperas del usuario (plan, aprobación o pregunta). |
| `completed` | Reactivo: lista de pendientes vacía con `canFinish` en `completed`. Deliberativo: todos los pasos vigentes `completed`. No lleva motivo. |
| `partial` | Se detuvo por `max_steps`, `replans_exhausted`, `no_alternatives`, `unrecoverable` o `restart`, pero hubo efectos sobre el entorno o al menos una llamada aprobada. |
| `failed` | Se detuvo por alguno de los motivos anteriores sin efectos ni llamadas aprobadas. |
| `cancelled` | El usuario canceló (`user_cancelled`), en cualquier momento. |

El motivo de detención es una lista cerrada: `max_steps`, `no_alternatives`, `security_denied` (histórico: para leer trazas anteriores; el motor ya no lo emite), `user_cancelled`, `replans_exhausted`, `restart` (la tarea seguía abierta cuando se reinició el servidor; ver [`CONTEXT_AND_MEMORY.md`](CONTEXT_AND_MEMORY.md) §6) y `unrecoverable` (falló un modelo o el catálogo de herramientas, o una vista no cupo en su límite; no la tarea en sí).

## 10. Errores y Límites
- **Transporte hacia modelos**: los fallos de red o HTTP 503 se reintentan una vez tras 1 s. El timeout y la cancelación nunca se reintentan.
- **Salidas inválidas o truncadas**: el modelo generativo reintenta una vez (`BUDGET.invalidResponseRetries = 1`) inyectando el motivo del error en el prompt; el modelo de decisión **no reintenta** por salida inválida (`retries = 0`). Si persiste: en argumentos es `args_invalid`; en la lista de pendientes o en decisión/verificación, `unrecoverable` (servicio no disponible).
- **Servicio no disponible** (conexión rechazada, timeout o HTTP de error): `queryModel` pausa la tarea y repite la MISMA consulta con espera creciente (2 s a 30 s) hasta `modelUnavailablePauseMaxMs` (10 min por defecto) o hasta que el usuario cancele; mientras dura, la tarea expone `paused` (campo del DTO y evento `paused` por SSE). Agotado el tope se registra el error `service_unavailable` (si ya hay un paso) y la tarea se cierra con `unrecoverable`. Una URL sin configurar y el desborde de contexto no se pausan: cierran de inmediato. En D0, la continuación y D5 (atajos que se pueden omitir) una respuesta inválida o un desborde no cierra la tarea: sigue por el flujo de siempre.
- **Desborde de contexto**: si un prompt no deja margen para la salida, o una vista no entra en su límite, la tarea se cierra con `unrecoverable` sin registrar error y sin repetir.
- **Cancelación cooperativa**: la señal de aborto llega a las esperas y a las llamadas en vuelo, y la tarea concluye sin tratarse como error. Una herramienta ya despachada queda `interrupted`.

Límites vigentes (definidos en `budget.ts`, `engine/limits.ts` y `config.ts`; los timeouts y el contexto son valores por defecto):

| Límite | Valor |
|---|---|
| Pasos máximos (`maxSteps`) | 20 (reactivo: tope de la tarea; deliberativo: tope por plan) |
| Replans (`maxReplans`) | 3 |
| Pasos fallidos seguidos (reactivo, `maxEscalations`) | 6 (el 7.º seguido cierra la tarea; un paso completado reinicia la cuenta) |
| Ejecuciones por paso (`maxCallsPerStep`) | 6 (llamadas que llegaron a la herramienta) |
| Intentos por paso (`maxAttemptsPerStep`) | 10 (toda llamada registrada salvo los rechazos del usuario: techo contra un modelo que da vueltas) |
| Bloqueos por repetición por paso (`maxRepeatsPerStep`) | 2 (el segundo falla el paso; si repetía una llamada ya aprobada, el paso se da por cumplido) |
| Rechazos de la revisión por paso (`maxReviewRejectionsPerStep`) | 2 (el segundo falla el paso) |
| Rechazos de la verificación por paso (`maxVerifyRejectionsPerStep`) | 2 (el segundo falla el paso con `verify_rejected`; no cuenta los errores de la herramienta) |
| Errores de la herramienta por paso (`maxToolErrorsPerStep`) | 3 (`tool_error` y `exception`; el tercero falla el paso con `tool_failed`) |
| Mismo error de la herramienta seguido por paso (`maxSameToolErrorsPerStep`) | 2 (el mismo error —sin `pid` ni duración— dos veces seguidas falla el paso con `tool_failed`, sin esperar al tercero) |
| Denegaciones por paso (`maxDeniedPerStep`) | 2 (Guard o lista negra: `tool_rejected`; servidor: `denied`; la segunda falla el paso, no la tarea) |
| Rechazos del usuario por paso (`maxUserRejectionsPerStep`) | 2 (el segundo falla el paso: `user_rejected`; no cuentan como intentos ni como ejecuciones) |
| Preguntas al usuario por paso (`maxQuestionsPerStep`) | 1 (las que redacta el modelo) |
| Preguntas de atasco por tarea (`maxStuckQuestionsPerTask`) | 1 (reactivo: un paso atascado por un dato que falta pausa la tarea y pregunta cómo seguir) |
| Preguntas de procesos por paso (`maxProcessPromptsPerStep`) | 3 (lo que pide un proceso de `run_command`; no gastan la anterior) |
| Salida de la lista de pendientes (`pending.maxTokens`) | 1024 tokens |
| Reintentos de transporte | 1, tras 1 s |
| Reintentos por salida inválida (`invalidResponseRetries`) | 1 |
| Tareas retenidas | 20 |
| Timeouts | Modelo generativo 120 s (180 s con razonamiento extendido); modelo de decisión 30 s; herramientas MCP 60 s (las propias fijan su plazo en el catálogo: `run_command` 315 s, `web_search` 150 s) |
| Contexto configurado | 16 384 tokens para ambos modelos |

## 11. Invariantes del Flujo
1. **Unicidad de ejecución**: toda herramienta se ejecuta exclusivamente a través de `runCall` y detrás de Guard (ver [`ARCHITECTURE.md`](ARCHITECTURE.md) y [`TOOLS.md`](TOOLS.md)).
2. **Un solo cierre**: solo `runTask` decide el cierre; `runStep` y `runCall` nunca escriben el estado terminal ni la respuesta.
3. **Pasos completados inmutables**: un replan nunca repite ni reemplaza pasos `completed`.
4. **Efectos permanentes**: los efectos ya aplicados no se retiran ante desvíos posteriores (ver [`CONTEXT_AND_MEMORY.md`](CONTEXT_AND_MEMORY.md)).
5. **Estado terminal cerrado**: una vez terminal, ninguna respuesta demorada ni evento tardío modifica el estado; el contexto rechaza toda escritura posterior.

## 12. Archivos Base
| Tema | Ruta en `src/core/` |
|---|---|
| Entrada y estrategia | `tasks.ts`, `engine/runTask.ts`, `engine/stepLoop.ts`, `engine/planner.ts`, `engine/pending.ts` |
| Llamadas y verificación | `engine/callRunner.ts` (encadena las fases), `engine/callPrepare.ts` y `engine/callDiscovery.ts` (herramienta y argumentos), `engine/callAuthorize.ts` (política y regla de confirmación), `engine/callConfirm.ts` (confirmación y D3), `engine/callExecute.ts` (despacho y registro), `engine/callRecord.ts`, `engine/verify.ts`, `engine/ask.ts` |
| Cierre y fallos | `engine/finalize.ts`, `engine/failures.ts`, `engine/runtime.ts` |
| Modelos y transporte | `models/decision.ts`, `models/qwen.ts`, `models/prompts.ts`, `models/stageRequests.ts`, `models/transport.ts`, `budget.ts` |
| Etapas de modelo (ids de traza: `probe`, `continuation`, `first_query`, `route`, `tool`, `review`, `verify`, `completion`, `recovery`, `args`, `question`, `plan`, `final`, `pending`) | `types/stages.ts` |
| D0, hilo y memoria | `engine/classify.ts`, `engine/firstQuery.ts`, `engine/thread.ts`, `engine/recalled.ts`, `src/memory/index.ts` |
| Limpieza de la respuesta final | `engine/finalClean.ts` |
| Estado vivo de la tarea y lista reactiva | `engine/state.ts` (hilo, última respuesta de D5, LLM caído), `engine/reactiveList.ts` y `engine/pendingList.ts` (la lista de pendientes), `engine/outcomes.ts` (resultados de llamada, paso y causas de fallo) |
| Recuperación en modo sombra | `engine/recoveryShadow.ts`, `engine/recoveryRules.ts` |
| Seguridad | `policy/guard.ts`, `policy/readOnly.ts`, `policy/sensitivePaths.ts` |
