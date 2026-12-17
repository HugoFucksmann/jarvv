/** Mensajes a la sesión y respuestas a lo que ella pregunta u ofrece (duda, oferta de seguir, memoria). */

import { useCallback, type Dispatch, type SetStateAction } from "react";
import { jarvisApi } from "../../services/jarvisApi.ts";
import type { ExecutionMode } from "../../types/ui.ts";
import type { MessageReplyDto, PendingOfferDto } from "../../types/api.ts";
import type { SessionNotice } from "./helpers.ts";
import type { ViewRefs } from "./helpers.ts";

export interface SessionActionsDeps {
  readonly refs: ViewRefs;
  readonly mode: ExecutionMode;
  readonly setMode: Dispatch<SetStateAction<ExecutionMode>>;
  readonly sessionNotice: SessionNotice | null;
  readonly setSessionNotice: Dispatch<SetStateAction<SessionNotice | null>>;
  readonly setPendingOffers: Dispatch<SetStateAction<PendingOfferDto[]>>;
  readonly runAccepted: (action: () => Promise<unknown>, fallbackMessage: string) => Promise<boolean>;
  /** Pide la tarea completa; `explicit` la deja como la que se ve. */
  readonly refreshTask: (taskId: string, explicit?: boolean) => Promise<void>;
}

export function useSessionActions({ refs, mode, setMode, sessionNotice, setSessionNotice, setPendingOffers, runAccepted, refreshTask }: SessionActionsDeps) {
  /** Lo que contestó la sesión: una tarea nueva pasa a verse; un texto o una duda se muestran en el aviso de la sesión. */
  const applyReply = useCallback(
    (reply: MessageReplyDto) => {
      if (reply.route === "new_task" && reply.taskId) {
        setSessionNotice(null);
        refs.stateReqSeq.current++;
        refs.isInitialSnapshotLoaded.current = true;
        refs.userClearedView.current = false;
        refs.activeTaskId.current = reply.taskId;
        void refreshTask(reply.taskId, true);
        return;
      }
      // Una propuesta de memoria llega también como oferta pendiente (evento `session_pending`), con sus botones.
      if (reply.pending) return;
      if (reply.clarify) setSessionNotice({ text: reply.clarify.question, clarifyId: reply.clarify.id });
      else if (reply.reply) setSessionNotice({ text: reply.reply });
    },
    [refs, refreshTask, setSessionNotice]
  );

  const runTask = useCallback(
    async (message: string, executionMode?: ExecutionMode): Promise<boolean> => {
      if (!message.trim()) return false;

      const effectiveMode = executionMode || mode;
      if (executionMode && executionMode !== mode) {
        setMode(executionMode);
      }

      return runAccepted(async () => {
        applyReply(await jarvisApi.sendMessage(message, effectiveMode));
      }, "Error al enviar el mensaje.");
    },
    [mode, setMode, runAccepted, applyReply]
  );

  const resolveClarify = useCallback(
    async (choice: "task" | "new"): Promise<boolean> => {
      const id = sessionNotice?.clarifyId;
      if (!id) return false;
      setSessionNotice(null);
      return runAccepted(async () => applyReply(await jarvisApi.resolveClarify(id, choice)), "Error al enviar la elección.");
    },
    [sessionNotice, setSessionNotice, runAccepted, applyReply]
  );

  const resolveOffer = useCallback(
    async (choice: "redo" | "skip" | "no"): Promise<boolean> => {
      const id = sessionNotice?.offer?.id;
      if (!id) return false;
      setSessionNotice(null);
      return runAccepted(async () => applyReply(await jarvisApi.resolveOffer(id, choice)), "Error al responder la oferta.");
    },
    [sessionNotice, setSessionNotice, runAccepted, applyReply]
  );

  const dismissSessionNotice = useCallback(() => setSessionNotice(null), [setSessionNotice]);

  /** Guarda o descarta una oferta. Devuelve el mensaje de la sesión, o el error (la oferta sigue abierta, por ejemplo si el valor parecía un secreto). */
  const resolvePending = useCallback(
    async (body: { id: string; choice: "save" | "discard"; key?: string; value?: string; trigger?: string }): Promise<string> => {
      try {
        const res = await jarvisApi.resolvePending(body);
        setPendingOffers((prev) => prev.filter((o) => o.id !== body.id));
        return res.message;
      } catch (err) {
        return err instanceof Error ? err.message : "No se pudo guardar.";
      }
    },
    [setPendingOffers]
  );

  return { runTask, resolveClarify, resolveOffer, dismissSessionNotice, resolvePending };
}
