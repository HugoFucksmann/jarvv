/** Síntesis de voz. */

import type express from "express";
import { streamSpeech } from "../../voice/tts.ts";
import type { VoiceConfig } from "../../voice/tts.ts";
import { text, messageOf } from "./shared.ts";
import { waitForDrain } from "./events.ts";

/** Tope del texto que se sintetiza en un request (una respuesta final larga ya es mucho audio). */
const TTS_MAX_CHARS = 20000;

/** `{ text }` -> audio PCM 16-bit, mono, 24 kHz, en streaming (`audio/L16`). Sin voz configurada responde 503. */
export function registerSpeech(router: express.Router, getVoice: () => VoiceConfig | null): void {
  router.post('/tts', async (req, res) => {
    const input = text(req.body?.text);
    if (!input) return void res.status(400).json({ error: 'Se requiere text.' });
    if (input.length > TTS_MAX_CHARS) return void res.status(400).json({ error: `text supera ${TTS_MAX_CHARS} caracteres.` });
    const voice = getVoice();
    if (!voice) return void res.status(503).json({ error: 'La voz está desactivada (voiceEnabled).' });

    const abort = new AbortController();
    res.on('close', () => abort.abort());
    try {
      const stream = streamSpeech(input, voice, abort.signal);
      // Se espera el primer fragmento antes de las cabeceras: si el servidor TTS falla, el cliente recibe un error y no un audio vacío.
      let next = await stream.next();
      if (next.done) return void res.status(422).json({ error: 'No hay texto que sintetizar.' });
      res.setHeader('Content-Type', 'audio/L16;rate=24000;channels=1');
      res.setHeader('Cache-Control', 'no-store');
      while (!next.done && !abort.signal.aborted) {
        if (!res.write(next.value)) await waitForDrain(res);
        next = await stream.next();
      }
      res.end();
    } catch (err: unknown) {
      if (abort.signal.aborted) return;
      // `fetch failed` esconde la causa real (ECONNREFUSED, timeout…) en `cause`.
      const cause = err instanceof Error && err.cause instanceof Error ? ` (${(err.cause as NodeJS.ErrnoException).code ?? err.cause.message})` : '';
      console.warn(`[TTS] ${messageOf(err, String(err))}${cause}: ${voice.baseUrl}`);
      if (!res.headersSent) res.status(502).json({ error: 'No se pudo conectar con el servidor de voz (voiceUrl). ¿Está corriendo scripts/phonon_server.py?' });
      else res.destroy();
    }
  });
}

// ───────────────────────── Catálogo y configuración ─────────────────────────
