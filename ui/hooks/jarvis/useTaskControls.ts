/** Respuestas del usuario a lo que la tarea espera (lista, aprobación, pregunta) y cancelación. */

import { useCallback } from "react";
import { jarvisApi } from "../../services/jarvisApi.ts";

export interface TaskControlsDeps {
  readonly runAction: <T>(action: () => Promise<T>, fallbackMessage: string) => Promise<T | undefined>;
  readonly runAccepted: (action: () => Promise<unknown>, fallbackMessage: string) => Promise<boolean>;
  readonly resolveTaskId: (explicit?: string) => string | undefined;
  readonly resolveWaitId: () => string | undefined;
  readonly refreshTask: (taskId: string) => Promise<void>;
}

export function useTaskControls({ runAction, runAccepted, resolveTaskId, resolveWaitId, refreshTask }: TaskControlsDeps) {
  const cancelTask = useCallback(
    async (explicitTaskId?: string): Promise<boolean> => {
      const res = await runAction(async () => {
        const targetId = resolveTaskId(explicitTaskId);
        const result = await jarvisApi.cancelTask(targetId);
        if (targetId) await refreshTask(targetId);
        return result;
      }, "Error al cancelar la tarea.");
      return Boolean(res);
    },
    [runAction, resolveTaskId, refreshTask]
  );

  const confirmList = useCallback(
    (items?: string[]): Promise<boolean> =>
      runAccepted(async () => {
        const targetId = resolveTaskId();
        await jarvisApi.confirmList(targetId, resolveWaitId(), items);
        if (targetId) await refreshTask(targetId);
      }, "Error al confirmar la lista."),
    [runAccepted, resolveTaskId, resolveWaitId, refreshTask]
  );

  const rejectList = useCallback(
    (): Promise<boolean> =>
      runAccepted(async () => {
        const targetId = resolveTaskId();
        await jarvisApi.rejectList(targetId, resolveWaitId());
        if (targetId) await refreshTask(targetId);
      }, "Error al rechazar la lista."),
    [runAccepted, resolveTaskId, resolveWaitId, refreshTask]
  );

  const modifyList = useCallback(
    (feedback: string): Promise<boolean> =>
      runAccepted(async () => {
        const targetId = resolveTaskId();
        await jarvisApi.modifyList(feedback, targetId, resolveWaitId());
        if (targetId) await refreshTask(targetId);
      }, "Error al pedir cambios en la lista."),
    [runAccepted, resolveTaskId, resolveWaitId, refreshTask]
  );

  const provideUserAnswer = useCallback(
    (answer: string): Promise<boolean> =>
      runAccepted(async () => {
        const targetId = resolveTaskId();
        await jarvisApi.provideUserAnswer(answer, targetId, resolveWaitId());
        if (targetId) await refreshTask(targetId);
      }, "Error al enviar respuesta interactiva."),
    [runAccepted, resolveTaskId, resolveWaitId, refreshTask]
  );

  const approvePending = useCallback(
    async (explicitTaskId?: string, explicitWaitId?: string, remember = false): Promise<boolean> =>
      runAccepted(async () => {
        const targetId = resolveTaskId(explicitTaskId);
        await jarvisApi.approvePending(targetId, explicitWaitId || resolveWaitId(), remember);
        if (targetId) await refreshTask(targetId);
      }, "Error al aprobar la operación pendiente."),
    [runAccepted, resolveTaskId, resolveWaitId, refreshTask]
  );

  const denyPending = useCallback(
    async (reason?: string, explicitTaskId?: string, explicitWaitId?: string): Promise<boolean> =>
      runAccepted(async () => {
        const targetId = resolveTaskId(explicitTaskId);
        await jarvisApi.denyPending(reason, targetId, explicitWaitId || resolveWaitId());
        if (targetId) await refreshTask(targetId);
      }, "Error al denegar la operación pendiente."),
    [runAccepted, resolveTaskId, resolveWaitId, refreshTask]
  );

  return { cancelTask, confirmList, rejectList, modifyList, provideUserAnswer, approvePending, denyPending };
}
