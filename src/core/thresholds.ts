/**
 * JARVIS Core — Umbrales de decisión: los cortes de probabilidad (y de parecido) con los que el código toma una decisión a partir de lo que respondió un modelo.
 *
 * Son perillas que se ajustan juntas midiendo con `eval`: están todas acá, con la medición que justifica cada valor, y no en el archivo que las usa. Sin lógica y sin
 * importaciones, para que cualquier capa (motor, modelos, tipos) pueda leerlas. Los conteos y topes de tamaño son de `budget.ts`.
 *
 * Una `noul` (probabilidad del «sí», 0,5 es «no sé») se acepta cuando llega al corte; ante la duda el código elige el lado seguro de cada decisión, que no siempre es el mismo
 * (cerrar la tarea exige más certeza que seguir ejecutándola), y por eso los cortes no son iguales.
 */

export const THRESHOLDS = {
  /** D0, primera consulta de una tarea. */
  firstQuery: {
    /** Es charla solo con esta probabilidad o más: lo que queda entre 0,5 y 0,7 sigue el flujo de hoy (las preguntas de hechos rondaban 0,51 a 0,65). */
    chat: 0.7,
    /** Son varias acciones con esta probabilidad de `multi` o más. */
    multi: 0.5,
  },

  /**
   * El pedido continúa la tarea anterior con esta probabilidad o más. Medido en 56 pedidos (28 seguimientos, 28 independientes): 0,3 detecta 28 de 28 con 0 falsos;
   * con 0,5 solo 19 de 28. Los seguimientos más cortos («traducilo al inglés», «abrí la primera») rondan 0,34 a 0,43. No detectar equivale al comportamiento de hoy.
   */
  continuation: 0.3,

  /** Revisión de argumentos: aprueba solo si la probabilidad de `approved` es al menos este valor (`reviewOutcome`). */
  review: 0.6,
  /** Umbral de D3 para un comando del nivel 2 de la lista negra (`sensitive`) o una escritura amarilla con `autoMode` encendido: más estricto que `review`. Provisorio: medir con el eval. */
  reviewSensitive: 0.65,

  /** Verificación del resultado: cada pregunta de `VERIFY_CHECKS` aprueba solo si su probabilidad llega a su corte. */
  verify: {
    /**
     * `ok` («¿el resultado trae datos o confirma el éxito?»). Más bajo que el de `cumple`: en los datasets de verificación `ok` separa casi sin errores (por debajo de 0,1 no hay
     * ningún «sí» y por encima de 0,1 los «sí» son el 99 %), y con 0,6 rechazaba 11 resultados buenos de 129 contra 2 con 0,3, sin aprobar ninguno malo más (1 en los dos casos).
     */
    ok: 0.3,
    /** `cumple`: una respuesta `noul` aprueba solo si llega a este valor (ante ambigüedad, no se aprueba). En su zona del medio (0,2 a 0,9) el modelo acierta como una moneda y mover el corte solo cambia qué error se comete. */
    cumple: 0.6,
  },

  /** Cierre de la tarea con la lista vacía. */
  completion: {
    /** Probabilidad mínima de `request_complete` para cerrar sin consultar al LLM (eval/exp/close_check.ts: 31/36 a 0,75; a 0,9 los falsos "no" se multiplican). */
    approve: 0.75,
    /**
     * D5 está segura de que falta algo con una probabilidad de `request_complete` por debajo de esto. Con esa seguridad, una lista de pendientes que el código vació por
     * parecerse a lo ya cumplido (`reconcileList`) no cierra la tarea: lo que pendientes propone se ejecuta (ver `runTaskLoop`).
     */
    incompleteBelow: 0.25,
    /**
     * Cobertura de la primera lista de pendientes (`covers`) desde la que, con todos sus ítems cumplidos y sin ningún paso fallido, la tarea cierra `completed` sin consultar a D5.
     * Cada ítem ya pasó la verificación de su paso y la lista cubre el pedido: lo que D5 aportaba (con la lista vacía, juzgar todo lo hecho junto) es lo que el modelo chico hace
     * peor (daba 0,28 a 0,46 con el pedido cumplido). El corte sale de `eval/exp/list_coverage.ts` sobre 417 listas con verdad conocida: con 0,99 acepta 7 % de las listas a las que les
     * falta una parte y manda a D5 el 28 % de las completas; con 0,75 a 0,80 aceptaría 60 % de las incompletas, por eso no sirve ese valor.
     */
    listCoverageClose: 0.99,
    /** Por debajo de esto la primera lista se marca en el log como posible pérdida de una parte del pedido (`listCoverage`). Solo informa. */
    coverageLow: 0.9,
  },

  /** Tipo de un ítem del plan: desde esta probabilidad de `gather` obtiene información; por debajo actúa (era el corte `info` del libro de requisitos). */
  itemKind: 0.5,

  /** El entregable usa lo averiguado (`deliverable_use`): desde esta probabilidad la sospecha de la comprobación de texto no es un hueco. Sin medir con un dataset: corte neutro. */
  deliverableUse: 0.5,

  /**
   * El pedido nombra el destino de la escritura (`place_named`). Exigente: aceptar de más escribe donde nadie dijo; rechazar de más solo le pregunta al usuario dónde, una vez.
   * Sin medir con un dataset.
   */
  placeNamed: 0.8,

  /**
   * R2 (cambiar de herramienta sin las que fallaron): probabilidad mínima de D2 para la herramienta que queda. Debajo, la ruta se da por agotada y el paso sube a R3. En la traza
   * real del 2026-12-13, sin `run_command` D2 eligió `open_on_screen` (58 %, abrió una ventana) y `system_info` (55 %) para «calcular las ventas»; las elecciones buenas de
   * esas trazas van de 70 % a 100 %. Muestra chica: se ajusta con más trazas.
   */
  toolSwitch: 0.65,

  /** Sesión (doc 05 §3): el mensaje responde la pregunta abierta. Sin medir: zona de duda ancha (0,3 a 0,7) que pregunta con botones. */
  isAnswer: { accept: 0.7, reject: 0.3 },
  /** Sesión: margen mínimo entre las dos opciones más probables del enrutador; debajo, se pregunta con botones. Sin medir. */
  messageRouteMargin: 0.2,

  /** Libro de requisitos: solo laboratorio (etapa `requirements` del eval); desde F3b el cierre usa el plan (`engine/task/planClosure.ts`). */
  requirements: {
    info: 0.5,
    gathered: 0.5,
    delivered: 0.5,
  },

  /** Desde esta probabilidad un ítem se toma como dependiente del ítem fallido (medido: los independientes dan 0,00 a 0,06 y los dependientes 0,98 a 1,00). */
  dependency: 0.5,

  /** Desde esta probabilidad una lectura se toma como relevante para el paso (medido: la propia da 0,98 a 1,00; las demás, 0,01 a 0,55). */
  readRelevance: 0.5,

  /** Parecido léxico (palabras compartidas sobre el ítem más corto) desde el que dos ítems de la lista se toman por el mismo (`sameItem`). No sale de un modelo. */
  sameItemOverlap: 0.6,
} as const;
