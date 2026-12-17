# Telegram y voz

Dos vías opcionales sobre la misma API HTTP ([`../api/JARVIS_API.md`](../api/JARVIS_API.md)): Telegram para pedir tareas y responderlas desde el teléfono, y la voz (TTS local) para leer las respuestas. Sin configurar nada, JARVIS funciona igual. Variables y opciones en [`../configuracion/CONFIGURACION.md`](../configuracion/CONFIGURACION.md).

## Telegram

El bot (`src/telegram/`) es un cliente más de la API, como la interfaz web: todo texto del chat va a la sesión con `POST /message` (`channel: "telegram"`), sigue los eventos por SSE y resuelve las esperas con botones (`/confirm-list`, `/approve`, `/deny`, `/cancel`). El bot no enruta: la sesión decide si un mensaje responde la pregunta abierta, corrige la tarea, pregunta cómo va, charla o es un pedido nuevo.

**Cómo está hecho.** `bot.ts` tiene `TelegramBridge`: sigue la única tarea en curso y se divide en lo que se envía al chat y lo que llega de la API (los eventos). Los comandos, los botones y el estado del chat están en `chatCommands.ts` (`ChatCommands`) y sus tipos y prefijos de botones en `bridgeTypes.ts`. Lo demás está en módulos chicos: `waitingPrompt.ts` (el texto y los botones de una lista de pendientes, una aprobación o una pregunta), `switches.ts` (`/auto` y `/voz`), `statusMessage.ts` (el mensaje de progreso que se edita) y `format.ts` (Markdown a HTML). Solo importa del núcleo tipos (`core/types/waiting.ts`, los eventos de `core/tasks/types.ts`): no ve el motor.

**Pruebas sin red.** `tests/telegram_bot.test.ts` levanta el puente completo contra un servidor HTTP local que hace de API de JARVIS (con su SSE) y un transformador de la API de grammY que anota cada llamada a Telegram; las actualizaciones del chat se entregan con `bot.handleUpdate`. `startTelegram` acepta `bot` y `polling: false` para eso: el bot real se prueba abriendo `/start` en el chat.

**Configuración** (`.env` en la raíz; ver `.env.example`):

| Variable | Qué es |
|---|---|
| `TELEGRAM_BOT_TOKEN` | Token de @BotFather. Es un secreto: no va en `jarvis-config.json` y `run_command` no lo hereda. |
| `TELEGRAM_CHAT_ID` | Id numérico de **tu chat privado** (@userinfobot lo dice). Obligatorio: sin él el bot no arranca. Los ids negativos (grupos) se rechazan porque cualquier miembro podría aprobar operaciones. |
| `TELEGRAM_MODE` | Opcional: `reactive` o `deliberative` (muestra la lista de pendientes para aprobarla o pedir cambios antes de ejecutar). Vacío = el modo por defecto del servidor. |

Al arrancar, el servidor dice `[Telegram] Desactivado: <motivo>` o `[telegram] @bot activo`.

**Comportamiento**
- Comandos (el menú aparece al escribir `/`; cada uno tiene un alias de una letra):
  - `/auto on|off` (`/a`): alterna `autoMode` en la configuración global. Las operaciones de nivel rojo y rutas sensibles siguen pidiendo confirmación igual. Sin argumento muestra el estado; encenderlo pide confirmar con un botón y explica los niveles (verde pasa, amarillo lo revisa D3 con el modo automático o te lo pregunta sin él, rojo siempre te lo pregunta). En una aprobación hay dos botones: «Aprobar una vez» y «Aprobar siempre en esta tarea» (este último no aparece para rutas o datos sensibles, lista negra ni lo no resoluble).
  - `/modo r|d` (`/m`): `r` reactivo, `d` deliberativo (también se entienden las palabras enteras). Vale para las tareas que se inician desde ese momento; vive en memoria y al reiniciar vuelve a `TELEGRAM_MODE`.
  - `/voz on|off` (`/v`): nota de voz de Telegram (`telegramVoice`). `/v ui on|off`: lectura en voz alta de la interfaz (`voiceEnabled`).
  - `/cancel` (`/c`) y `/start` (ayuda).
  - `/recordar <dato>` (`/r`): «acordate que…»; llega la propuesta con botones para recordarla o no. `/memoria`: lo que recuerda, con un botón para borrar cada dato. `/rutina`: las rutinas; `/rutina borrar <nombre>`.
- Una tarea a la vez. El bot sigue las tareas que la sesión lanza desde Telegram (también un pedido que esperaba en la cola: evento `session_task`); las de la interfaz no generan mensajes. `/cancel` la cancela.
- Con una tarea en curso, un mensaje no se rechaza: la sesión contesta el estado, la charla o «Lo anoto; lo hago cuando termine…» (cola), o aplica la corrección. Si duda, pregunta con dos botones: «Para la tarea en curso» / «Es algo nuevo».
- Las ofertas de guardar llegan con botones: «¿Recuerdo que X es Y?» (un dato que hubo que preguntar o una corrección) y «¿Guardo esto como rutina?» al terminar una tarea de varios pasos; para la rutina, el bot pide la frase que la activa con el mensaje siguiente.
- Tras un reinicio con una tarea a medias, llega «Se reinició mientras hacía…» con botones para seguir (rehacer el último ítem o darlo por hecho) o no.
- Un mensaje de progreso que se edita (pasos, qué hace cada llamada, su resultado y veredicto) y "escribiendo…" mientras trabaja; al terminar, la respuesta final como mensaje nuevo.
- Planes, aprobaciones y preguntas llegan con botones. Los botones se quitan cuando la espera se resuelve (aquí, en la interfaz o por cancelación). Si los argumentos de una aprobación no entran enteros en el chat, no se ofrece "Aprobar": se aprueba desde la interfaz.
- Los mensajes pendientes de cuando JARVIS estaba apagado se descartan al arrancar.

## Voz

`scripts/phonon_server.py` levanta un servidor TTS local (Phonon) con API compatible con OpenAI. JARVIS lo consume en `POST /api/jarvis/tts` (audio PCM 16-bit, mono, 24 kHz, en streaming).

**Configuración** (`jarvis-config.json` o Ajustes → Voz): `voiceEnabled` (la interfaz lee la respuesta final; botón Leer/Detener), `telegramVoice` (Telegram suma una nota de voz al texto), `voiceUrl` (`http://127.0.0.1:8880`) y `voiceName`.

**Servidor de voz**

```powershell
python -m venv .venv-tts
.venv-tts\Scripts\python -m pip install ptts fastapi uvicorn
.venv-tts\Scripts\python scripts/phonon_server.py
```

- El modelo en español (`gradium/phonon-40m-es`) es *gated*: hay que aceptar sus términos en Hugging Face y poner `HF_TOKEN` en `.env` (el script lo lee). Sin acceso se corta con un mensaje claro; `PTTS_ALLOW_EN_FALLBACK=1` permite el modelo público en inglés (el español suena con acento).
- Las notas de voz de Telegram necesitan `ffmpeg` (PCM → OGG/Opus): `winget install Gyan.FFmpeg`. Se busca en `FFMPEG_PATH`, en el PATH y en la carpeta de winget; sin él, el texto llega igual y se avisa al arrancar. La nota lee como mucho unos 1500 caracteres, cortados en una frase entera.
- Con la interfaz abierta en varias pestañas del mismo navegador, solo una lee cada respuesta.
