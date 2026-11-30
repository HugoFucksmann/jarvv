/**
 * Tabla única de valores provisorios o tentativos (PLAN_CONTEXT.md v0.38, PLAN_FLUJO.md v0.9).
 *
 * Vive FUERA de `ctx/` y el contexto no la importa (principio 5): quien crea el contexto toma de aquí los valores y se
 * los pasa a `create.context` como parámetros. Cada entrada declara si es provisoria, qué sección del diseño la
 * origina y qué fase la consume. Las fases siguientes agregan sus valores a esta misma tabla.
 */

export const BUDGET = {
  // ── Topes que `apply` valida (se pasan a `create.context`) ──
  /** Tope de largo de `summary` (9). */
  summaryMax: 2500,
  /** Tope del valor de un hecho (9). */
  factValueMax: 500,
  /** Tope de la instrucción con que el usuario pide cambios a la lista de pendientes. */
  feedbackMax: 1500,
  /** Profundidad máxima de un valor JSON escrito (`args`): niveles de contenedores contando la raíz (9). */
  jsonMaxDepth: 6,
  /** Tope de clave de `recalled` (`MEMORIA_CONTEXTO_DISENO.md` §7.2). */
  recalledKeyMax: 80,
  /** Tope del valor de `recalled` para `user_memory` (§7.2). */
  recalledValueMax: 300,
  /** Tope del valor de `recalled` para `thread` (`previous_request`, `previous_answer`). */
  threadValueMax: 8000,

  // ── Recorte que aplica quien ejecuta (no lo valida `apply`) ──
  /**
   * Recorte por defecto de los strings de `args` (5.2, 9). `ARGS_MAX` (el máximo que valida `apply`) NO está en esta
   * tabla: se calcula desde el catálogo de herramientas como el mayor de este valor y de las excepciones `argCaps`.
   */
  argsStringDefault: 300,

  // ── Límites del motor (5.2) ──
  // Reintentos y fallos seguidos: un intento y un reintento (2) por paso; los topes de pasos y llamadas, ajustados al uso real.
  maxSteps: 20,
  /** Pasos fallidos SEGUIDOS (sin un paso completado en el medio) antes de cerrar la tarea (`no_alternatives`): ver `escalationsExceeded` en `engine/limits.ts`. */
  maxEscalations: 6,
  /** Ejecuciones por paso: llamadas que llegaron a la herramienta (lo que cuesta de verdad). Ver `engine/limits.ts`. */
  maxCallsPerStep: 6,
  /** Intentos por paso: toda llamada registrada salvo `user_rejected`, incluidas las que no tocaron la herramienta (bloqueadas, argumentos inválidos...). Techo contra un modelo que da vueltas. */
  maxAttemptsPerStep: 10,
  /** Veces que se vuelve a pedir la lista de pendientes (con más temperatura) cuando tras un fallo vuelve idéntica al ítem que falló, antes de cerrar `no_alternatives`. */
  maxListRewriteRetries: 1,
  /** Veces que se vuelve a generar los argumentos (con más temperatura) cuando salen idénticos a una llamada ya hecha, antes de dejar que el anti-bucle la bloquee. */
  argsRegenerations: 2,
  /** Llamadas bloqueadas por repetición (`loop_blocked`) que fallan el paso: 2 = un solo reintento. */
  maxRepeatsPerStep: 2,
  /** Llamadas rechazadas por la revisión (`args_invalid`) que fallan el paso: 2 = un solo reintento. */
  maxReviewRejectionsPerStep: 2,
  /** Llamadas rechazadas por la verificación (Decisión 4, `verdict = rejected`, sin contar los errores de herramienta) que fallan el paso: 2 = un solo reintento. Tras eso la recuperación reescribe el ítem. */
  maxVerifyRejectionsPerStep: 2,
  /** Errores de la herramienta (`tool_error`: error, tiempo agotado o código de salida distinto de 0; y `exception`) que fallan el paso: 3 = dos reintentos. Cuenta aparte de los rechazos de la verificación: un error de la herramienta casi siempre se corrige cambiando los argumentos, y un resultado que no cumple lo pedido no. El tercer intento solo existe si el error CAMBIÓ: ver `maxSameToolErrorsPerStep`. */
  maxToolErrorsPerStep: 3,
  /** Veces seguidas que la herramienta devuelve el MISMO error (mismo texto, sin contar pid ni duración) en un paso: 2 = ante el mismo error dos veces, el paso falla sin gastar un tercer intento. Si el error cambia, el modelo está corrigiendo y rige `maxToolErrorsPerStep`. */
  maxSameToolErrorsPerStep: 2,
  /** Rechazos del usuario (`user_rejected`) que fallan el paso: 2 = el usuario ya dijo que no dos veces; no se le vuelve a pedir lo mismo. No cuentan para el tope de llamadas. */
  maxUserRejectionsPerStep: 2,
  /**
   * Denegaciones que fallan el paso: llamadas que la política no deja ejecutar (Guard o lista negra: `tool_rejected`) o que el servidor de la
   * herramienta rechaza (`denied`). 2 = el modelo ve el motivo y prueba otro camino una vez; si vuelve a chocar, el paso falla (no la tarea).
   */
  maxDeniedPerStep: 2,
  /**
   * Umbral de D3 para un comando del nivel 2 de la lista negra (`sensitive`) con `autoMode` encendido: aprueba solo si la
   * probabilidad de `approved` llega a este valor (el resto de las escrituras usa `REVIEW_APPROVE`, 0,6). Provisorio: medir con el eval.
   */
  sensitiveApprove: 0.65,
  /**
   * Veces que un paso reintenta tras un `info_missing` de la revisión de argumentos (D3) antes de preguntarle al usuario. D3 devuelve `info_missing` cuando duda (si `approved` no llega al umbral, gana
   * la opción de rechazo más probable) y no dice QUÉ falta: preguntar a la primera era pedirle al usuario un dato que nadie identificó. El pre-chequeo sí dice qué parámetro quedó vacío: ese pregunta
   * enseguida. Ver `infoMissingAction` en `engine/infoMissing.ts`.
   */
  maxInfoMissingRetriesPerStep: 1,
  /** Preguntas al usuario (`ask_user`) por paso: las que redacta el modelo (falta un dato, el paso se atascó). */
  maxQuestionsPerStep: 1,
  /**
   * Preguntas de atasco por tarea: cuando un paso se atasca (`repeat_blocked` o `call_cap`) por un dato que falta (`info_missing`) sin que el usuario haya podido intervenir, la tarea se pausa una vez y
   * le pregunta cómo seguir (ver `askStuck` en `engine/ask.ts`). La espera depende del usuario, no del modelo; el tope evita volver a molestarlo por lo mismo.
   */
  maxStuckQuestionsPerTask: 1,
  /**
   * Preguntas por tarea tras un paso que falló porque el usuario rechazó la operación (`user_rejected`): el rechazo del diálogo de aprobación no trae motivo (la interfaz manda un texto fijo),
   * y sin saber qué no le gustó el modelo repite la misma operación. La tarea se pausa una vez y le pregunta qué cambiar (ver `askRejected` en `engine/ask.ts`).
   */
  maxRejectionQuestionsPerTask: 1,
  /**
   * Preguntas al usuario por paso con lo que pide un proceso (`waiting_input` de `run_command`): no gastan `maxQuestionsPerStep`. 3 = un instalador
   * que pregunta dos o tres veces; cada respuesta es además una ejecución, así que `maxCallsPerStep` sigue acotando el paso.
   */
  maxProcessPromptsPerStep: 3,
  /** Tamaño de las ventanas recientes con 0, 1 y 2 o más escalaciones (9). */
  recentWindows: [2, 5, 10],

  // ── Ejecutor (Fase 5) ──
  /** Repeticiones de una consulta a un modelo ante una respuesta inválida o truncada (no ante desborde): LLM (Qwen) y Decision (D4). */
  invalidResponseRetries: 1,
  /** Largo máximo del argumento principal dentro del `label` de una ref (D8). */
  refLabelChars: 200,
  /** Generación del texto de la pregunta al usuario (`ask_user`, D17). */
  ask: {
    /** Tope de tokens de salida de `generateQuestion`. */
    maxTokens: 300,
  },
  /** Lista de pendientes: sin thinking, salvo la que el usuario revisa en el modo deliberativo (`thinking: "low"`). */
  pending: {
    /** Tope de tokens de salida de `generatePendingFromView`. */
    maxTokens: 1024,
    /** Con thinking el razonamiento consume parte de la salida: tope de tokens de la lista que se muestra al usuario. */
    thinkingMaxTokens: 4096,
  },

  // ── Topes por sección y por elemento de las vistas (8.2, 9) ──
  /**
   * Los aplican los adaptadores y los renderizadores al armar el texto (nunca `apply`). Los recortes por elemento llevan el
   * marcador `…(+N)`; en `userInput` y `env` se muestran los elementos más recientes que quepan, sin cortar uno.
   * Los conteos (`done`, `lastReads`, `refs`, `evidence`) son elementos, el resto son caracteres.
   */
  caps: {
    request: 4000,
    /** Solicitud completa que ve Decisión 1: la pista de dónde o cómo hacerlo suele estar al principio; el resto cuesta tokens de decisión. */
    routeRequest: 1000,
    step: 4000,
    /** Línea de llamada `L`. */
    line: 300,
    /** Llamada hecha en `forPending`: `args` y `summary`, cada uno con este tope. */
    pendingEntry: 600,
    /** Fallo `F`: `L` + `args` + `summary`. */
    failureArgs: 500,
    failureSummary: 600,
    /** Resumen de un intento no aprobado que ven Decisión 1 y 2 (solo si explica el fallo). */
    attemptSummary: 200,
    /** Resultado del último intento fallido de la misma herramienta (`forArgs`, `lastError`). */
    lastErrorSummary: 800,
    /** Lectura: `L` + `args` + `summary` completo + marca de ref. */
    readArgs: 600,
    readSummary: 2500,
    /** Llamada evaluada (`forVerify`) y llamada rechazada (`forAsk`). */
    evaluatedArgs: 2000,
    rejectedSummary: 800,
    done: 30,
    lastResultSummary: 2500,
    lastReads: 3,
    /** Lecturas que ve el paso que escribe un texto compuesto con lo leído (`composesFromReads`): las más recientes, hasta este tope. Con 3 la más vieja de una tarea de 4 búsquedas desaparecía y el archivo salía con «no disponible» (traza del viaje a Mendoza, 2026-11-27; con todas, 8 de 8 corridas incluyen el dato). */
    readsForContent: 8,
    userInput: 6000,
    env: 1000,
    /** Reserva común de efectos y posibles efectos: nunca se recortan; si no entran, la vista falla en voz alta. */
    effectsReserve: 12000,
    candidate: 6000,
    /** Schema limpio de la herramienta candidata (`forReview`, Decisión 3). */
    candidateSchema: 3000,
    evidence: 38,
    evidenceSummary: 1500,
    /** Cantidad máxima de hechos de `user_memory` que se muestran en una vista (`MEMORIA_CONTEXTO_DISENO.md` §8). */
    recalled: 3,
  },

  // ── Extractores de resultados (Fase 4) ──
  /**
   * Lo que cada extractor deja en el `summary` antes de recortar al tope `summaryMax`. Son los literales de los
   * extractores (`result/extractors/*`), movidos a la tabla única (D7 de la Fase 4).
   */
  extract: {
    /** Texto largo sin extractor propio (genérico): caracteres del inicio y del final que se conservan. */
    textHeadChars: 750,
    textTailChars: 750,
  },
} as const;
