/**
 * JARVIS Core — Medidor del carril de inferencia. Fuera de `models/` para que el motor (que no importa los modelos) pueda abrir un medidor al capturar una consulta y el
 * transporte (`models/transport.ts`) le sume la espera de turno de `models/lane.ts`.
 */

import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Medidor del carril: cuánto esperó turno una consulta (la traza separa esa espera del tiempo del modelo). Viaja por el contexto asíncrono, como la prioridad: quien
 * captura una consulta (`engine/shared/capture.ts`) abre un medidor y `postJson` le suma la espera de cada pedido que sale de ahí (una consulta puede repetir el pedido).
 */
export interface LaneMeter {
  waitMs: number;
}

const meters = new AsyncLocalStorage<LaneMeter>();

/** Corre `fn` sumando en `meter` la espera de turno de sus consultas. */
export function meterLane<T>(meter: LaneMeter, fn: () => Promise<T>): Promise<T> {
  return meters.run(meter, fn);
}

/** El medidor del contexto actual, si hay uno. */
export function currentMeter(): LaneMeter | undefined {
  return meters.getStore();
}
