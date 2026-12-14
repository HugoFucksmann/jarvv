/**
 * Capacidades de herramientas.
 * DOWNLOAD y CONFIGURATION: reservadas; ninguna herramienta del manifest las usa hoy (Guard y
 * NEEDS_APPROVAL ya las contemplan). COMMAND_EXECUTION solo la usa UNKNOWN_TOOL_POLICY (herramientas
 * no catalogadas); run_command y stop_process son PROCESS_CONTROL.
 */
export type Capability =
  | "READ"
  | "PROCESS_CONTROL"
  | "FILE_READ"
  | "FILE_WRITE"
  | "COMMAND_EXECUTION"
  /** Delegar un ítem a un agente externo (ruta `agents`, doc de rediseño 03). */
  | "DELEGATION"
  | "DOWNLOAD"
  | "CONFIGURATION";

/** Nivel de aprobación de una escritura: verde pasa sin confirmación, amarillo lo revisa la decisión (o se confirma) y rojo siempre lo confirma el usuario. */
export type ApprovalTier = "green" | "yellow" | "red";

/** Gravedad de una regla de política: `guard` deniega, `blocked` rechaza con razón escrita, `sensitive` exige revisión estricta. */
export type RuleTier = "guard" | "blocked" | "sensitive";

/** Lo que encuentra una regla de política sobre un comando o una llamada. */
export interface RuleFinding {
  readonly tier: RuleTier;
  /** Identificador estable de la regla (sirve para configurar o para los mensajes). */
  readonly id: string;
  /** Texto en inglés que ve el modelo. */
  readonly reason: string;
}

type GuardResult = "ALLOW" | "DENY" | "APPROVAL";

export interface GuardDecision {
  decision: GuardResult;
  reason?: string;
  /** Con `APPROVAL`: la confirmación del usuario es obligatoria aunque `autoMode` esté encendido (rutas sensibles). */
  mandatory?: boolean;
  capability: Capability;
}

/** Política de repetición de una herramienta (ver `RepeatPolicy` en `ctx/derive.ts`, que el contexto define por su cuenta). */
export type RepeatPolicy = "strict" | "retry_failed" | "rerun" | "allow";

export interface ToolPolicy {
  capability: Capability;
  requiresApproval: boolean;
  mutates: boolean;
  emptyIsError: boolean;
  /** Qué hacer con una llamada idéntica a una ya ejecutada (`strict`, `retry_failed`, `allow`); ver `isRepeat` en `ctx/derive.ts`. */
  repeat: RepeatPolicy;
}
