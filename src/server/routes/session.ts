/** Sesión: mensajes del usuario, dudas del enrutador y ofertas. */

import type express from "express";
import { TASK_MODES } from "../../core/ctx/index.ts";
import type { SessionManager } from "../../core/session/session.ts";
import { CHANNELS } from "../../core/session/types.ts";
import type { Channel } from "../../core/session/types.ts";
import { text, isMode, messageOf } from "./shared.ts";

/** Turnos de la sesión que devuelve `GET /session` (los más recientes). */
const SESSION_TURNS_MAX = 100;

const channelOf = (value: unknown): Channel | undefined => (typeof value === 'string' && (CHANNELS as readonly string[]).includes(value) ? (value as Channel) : undefined);

/**
 * La entrada única de mensajes: todo canal escribe a `POST /message` y la sesión decide (respuesta, nota, estado, charla, cola o tarea nueva). `POST /message/clarify`
 * resuelve una duda del enrutador; `POST /session/resume`, la oferta de seguir una tarea cortada por un reinicio.
 */
export function registerSession(router: express.Router, session: SessionManager): void {
  router.post('/message', async (req, res) => {
    const message = text(req.body?.message);
    if (!message) return void res.status(400).json({ error: 'Mensaje requerido.' });
    const mode = req.body?.mode;
    if (mode !== undefined && !isMode(mode)) return void res.status(400).json({ error: `Modo inválido; use ${TASK_MODES.join(' o ')}.` });
    const channel = req.body?.channel === undefined ? 'api' : channelOf(req.body.channel);
    if (!channel) return void res.status(400).json({ error: `Canal inválido; use ${CHANNELS.join(', ')}.` });
    try {
      res.json(await session.message(message, channel, mode));
    } catch (err: unknown) {
      res.status(500).json({ error: messageOf(err, 'Error al procesar el mensaje.') });
    }
  });

  router.post('/message/clarify', async (req, res) => {
    const id = text(req.body?.id);
    const choice = req.body?.choice;
    if (!id || (choice !== 'task' && choice !== 'new')) return void res.status(400).json({ error: "Se requieren id y choice ('task' o 'new')." });
    const reply = await session.resolveClarify(id, choice);
    if (reply === null) return void res.status(409).json({ error: 'Esa duda ya no está abierta.' });
    res.json(reply);
  });

  router.post('/session/resume', (req, res) => {
    const id = text(req.body?.id);
    const choice = req.body?.choice;
    if (!id || (choice !== 'redo' && choice !== 'skip' && choice !== 'no')) return void res.status(400).json({ error: "Se requieren id y choice ('redo', 'skip' o 'no')." });
    const reply = session.resolveOffer(id, choice, channelOf(req.body?.channel) ?? 'api');
    if (reply === null) return void res.status(409).json({ error: 'Esa oferta ya no está abierta.' });
    res.json(reply);
  });

  router.get('/session', (_req, res) => {
    const data = session.snapshot;
    res.json({ id: data.id, active: data.active, queue: data.queue, clarify: data.clarify, offer: data.offer, pending: data.pending, turns: data.turns.slice(-SESSION_TURNS_MAX) });
  });

  // Una oferta de guardar (hecho o rutina): `save` (con `key`/`value` corregidos, o `trigger`/`name` de la rutina) o `discard`. 422 si no se pudo guardar (secreto, sin frase…): la oferta sigue abierta.
  router.post('/session/pending', (req, res) => {
    const id = text(req.body?.id);
    const choice = req.body?.choice;
    if (!id || (choice !== 'save' && choice !== 'discard')) return void res.status(400).json({ error: "Se requieren id y choice ('save' o 'discard')." });
    const result = session.resolvePending(id, {
      choice,
      ...(text(req.body?.key) ? { key: text(req.body.key) } : {}),
      ...(text(req.body?.value) ? { value: text(req.body.value) } : {}),
      ...(text(req.body?.trigger) ? { trigger: text(req.body.trigger) } : {}),
      ...(text(req.body?.name) ? { name: text(req.body.name) } : {}),
    });
    if (result === null) return void res.status(409).json({ error: 'Esa oferta ya no está abierta.' });
    if (!result.ok) return void res.status(422).json({ error: result.message });
    res.json({ ok: true, message: result.message });
  });
}

// ───────────────────────── Memoria y rutinas (doc de rediseño 06) ─────────────────────────
