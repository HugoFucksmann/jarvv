/** Comandos del chat de Telegram y botones de los avisos (la parte de `TelegramBridge` que no sigue tareas). */

import type { Context } from "grammy";
import { InlineKeyboard } from "grammy";
import type { MessageReply } from "../core/session/types.ts";
import type { Waiting } from "../core/types/waiting.ts";
import type { JarvisApi } from "./api.ts";
import { MODE_LABEL, parseMode } from "./commands.ts";
import type { TelegramConfig } from "./config.ts";
import { AUTO_CONFIRM_CALLBACK } from "./switches.ts";
import { tagOf } from "./waitingPrompt.ts";
import { CLARIFY_CALLBACK, FORGET_CALLBACK, PENDING_CALLBACK, RESUME_CALLBACK, UNDO_CALLBACK } from "./bridgeTypes.ts";

/** Lo que el chat recuerda entre mensajes: el modo, lo que espera confirmación y lo último que mostró. */
export class ChatState {
  /** Modo de las tareas que se inician desde Telegram: parte del entorno y se cambia con /modo (en memoria: al reiniciar vuelve al del entorno). */
  mode: TelegramConfig["mode"];
  /** La última tarea iniciada desde este chat: la que revierte `/deshacer`. */
  lastTaskId: string | null = null;
  /** Lo que `/deshacer` mostró y espera confirmación (una sola por lote, doc 07 §7.2). */
  undoOffer: { ids: string[]; conflicts: boolean } | null = null;
  /** El próximo texto son los cambios que se piden a la lista (botón «modificar»). */
  awaitingFeedback = false;
  /** Oferta de rutina aceptada que espera la frase de activación (el próximo texto). */
  awaitingTrigger: string | null = null;
  /** Claves que mostró `/memoria`, para los botones de borrar (el `callback_data` no entra una clave larga). */
  shownKeys: string[] = [];

  constructor(mode: TelegramConfig["mode"]) {
    this.mode = mode;
  }
}

interface ChatCommandsDeps {
  readonly api: JarvisApi;
  readonly state: ChatState;
  /** La tarea que se sigue y lo que espera, o `null`. */
  readonly current: () => { taskId: string; waiting: Waiting | null } | null;
  readonly sendRich: (md: string, replyMarkup?: InlineKeyboard) => Promise<number | undefined>;
  /** Lo que se hace con la respuesta de la sesión a un botón de duda u oferta. */
  readonly afterMessage: (reply: MessageReply) => Promise<void>;
}

/** Comandos del chat (`/modo`, `/cancel`, `/deshacer`, `/memoria`, `/rutina`) y los botones de los avisos. */
export class ChatCommands {
  private readonly api: JarvisApi;
  private readonly state: ChatState;
  private readonly current: ChatCommandsDeps["current"];
  private readonly sendRich: ChatCommandsDeps["sendRich"];
  private readonly afterMessage: ChatCommandsDeps["afterMessage"];

  constructor(deps: ChatCommandsDeps) {
    this.api = deps.api;
    this.state = deps.state;
    this.current = deps.current;
    this.sendRich = deps.sendRich;
    this.afterMessage = deps.afterMessage;
  }

  async onModeCommand(ctx: Context & { match: string }): Promise<void> {
    const arg = ctx.match.trim();
    const wanted = parseMode(arg);
    if (arg && !wanted) return void (await ctx.reply("Uso: /modo r o /modo d (deliberativo). Sin argumento muestra el actual."));
    if (wanted) this.state.mode = wanted;
    const text = this.state.mode ? MODE_LABEL[this.state.mode] : "el del servidor";
    await ctx.reply(
      wanted
        ? `Modo ${text}. Vale para las tareas que inicies desde ahora${this.current() ? " (la que está en curso sigue como estaba)" : ""}.`
        : `Modo de las tareas de Telegram: ${text}.`,
    );
  }

  async onCancelCommand(ctx: Context): Promise<void> {
    const current = this.current();
    if (!current) return void (await ctx.reply("No hay tarea en curso."));
    const res = await this.api.post("/cancel", { taskId: current.taskId });
    if (!res.ok) await ctx.reply(`⚠️ ${res.error}`);
  }

  /** `/deshacer`: lo que se puede revertir de la última tarea de este chat, con UNA confirmación para todo el lote (doc de rediseño 07 §7). */
  async onUndoCommand(ctx: Context): Promise<void> {
    if (this.current()) return void (await ctx.reply("Hay una tarea en curso: esperá a que termine para deshacer."));
    if (!this.state.lastTaskId) return void (await ctx.reply("No hay una tarea de este chat para deshacer."));
    const res = await this.api.get<{ entries: { id: string; tool: string; coverage: string; summary: string; conflict: string | null }[] }>(
      `/undo?taskId=${encodeURIComponent(this.state.lastTaskId)}`,
    );
    if (!res.ok) return void (await ctx.reply(`⚠️ ${res.error}`));
    const entries = res.data.entries;
    if (entries.length === 0) return void (await ctx.reply("No hay nada para deshacer de la última tarea."));
    const conflicts = entries.filter((e) => e.conflict !== null);
    this.state.undoOffer = { ids: entries.map((e) => e.id), conflicts: conflicts.length > 0 };
    const lines = entries.map((e) => `• ${e.summary}${e.coverage === "full" ? "" : " (parcial)"}${e.conflict ? ` — ⚠️ ${e.conflict}` : ""}`);
    const keyboard = new InlineKeyboard().text("↩️ Deshacer", `${UNDO_CALLBACK}:y`);
    if (conflicts.length > 0) keyboard.text("⚠️ Restaurar igual", `${UNDO_CALLBACK}:f`);
    keyboard.text("Cancelar", `${UNDO_CALLBACK}:n`);
    await this.sendRich(`**Se va a revertir:**\n${lines.join("\n")}${conflicts.length > 0 ? "\n\nLo que cambió después no se toca, salvo con «Restaurar igual»." : ""}`, keyboard);
  }

  /** `/memoria`: los hechos guardados, con un botón para borrar cada uno. */
  async onMemoryCommand(ctx: Context): Promise<void> {
    const res = await this.api.get<{ facts: { key: string; value: string; origin?: string }[] }>("/memory");
    if (!res.ok) return void (await ctx.reply(`⚠️ ${res.error}`));
    const facts = res.data.facts;
    if (facts.length === 0) return void (await ctx.reply("No recuerdo nada todavía. Usá /recordar para guardar un dato."));
    this.state.shownKeys = facts.slice(0, 30).map((f) => f.key);
    const keyboard = new InlineKeyboard();
    for (const [i, key] of this.state.shownKeys.entries()) keyboard.text(`🗑 ${key.length > 28 ? `${key.slice(0, 27)}…` : key}`, `${FORGET_CALLBACK}:${i}`).row();
    await this.sendRich(`**Lo que recuerdo:**\n${facts.map((f) => `• ${f.key}: ${f.value}`).join("\n")}`, keyboard);
  }

  /** `/rutina`: las rutinas; `/rutina borrar <nombre>`. Se crean aceptando la oferta al terminar una tarea de varios pasos. */
  async onRoutineCommand(ctx: Context & { match: string }): Promise<void> {
    const arg = ctx.match.trim();
    const del = /^(?:borrar|eliminar|delete)\s+(.+)$/i.exec(arg);
    if (del) {
      const res = await this.api.post("/routines/delete", { name: del[1].trim() });
      return void (await ctx.reply(res.ok ? "🗑 Rutina borrada." : `⚠️ ${res.error}`));
    }
    const res = await this.api.get<{ routines: { name: string; triggers: string[]; items: string[] }[] }>("/routines");
    if (!res.ok) return void (await ctx.reply(`⚠️ ${res.error}`));
    if (res.data.routines.length === 0) return void (await ctx.reply("No hay rutinas. Al terminar una tarea de varios pasos te ofrezco guardarla como rutina."));
    await this.sendRich(
      res.data.routines.map((r) => `**${r.name}** («${r.triggers.join("», «")}»)\n${r.items.map((it, i) => `${i + 1}. ${it}`).join("\n")}`).join("\n\n"),
    );
  }

  /** Un botón de un aviso: la decisión sobre la espera actual (si el botón es de otra, ya no aplica). */
  async onButton(ctx: Context): Promise<void> {
    const [act, tag] = (ctx.callbackQuery?.data ?? "").split(":");

    if (act === UNDO_CALLBACK) {
      await ctx.answerCallbackQuery();
      await ctx.editMessageReplyMarkup().catch(() => { });
      const offer = this.state.undoOffer;
      this.state.undoOffer = null;
      if (offer === null || tag === "n") return void (await ctx.reply("No se deshizo nada."));
      const res = await this.api.post<{ results: { outcome: string; detail: string }[] }>("/undo", { ids: offer.ids, force: tag === "f" });
      if (!res.ok) return void (await ctx.reply(`⚠️ ${res.error}`));
      const icon: Record<string, string> = { undone: "↩️", conflict: "⚠️", failed: "❌" };
      return void (await ctx.reply(res.data.results.map((r) => `${icon[r.outcome] ?? "•"} ${r.detail}`).join("\n") || "No había nada para deshacer."));
    }

    if (act === PENDING_CALLBACK) {
      await ctx.answerCallbackQuery();
      await ctx.editMessageReplyMarkup().catch(() => { });
      const id = (ctx.callbackQuery?.data ?? "").split(":")[2] ?? "";
      if (tag === "s" && id.startsWith("routine")) {
        this.state.awaitingTrigger = id;
        return void (await ctx.reply("¿Con qué frase la activo? (por ejemplo: modo trabajo)"));
      }
      const res = await this.api.post<{ message: string }>("/session/pending", { id, choice: tag === "s" ? "save" : "discard" });
      return void (await ctx.reply(res.ok ? res.data.message : `⚠️ ${res.error}`));
    }

    if (act === FORGET_CALLBACK) {
      await ctx.answerCallbackQuery();
      const key = this.state.shownKeys[Number(tag)];
      if (key === undefined) return void (await ctx.reply("Ya no aplica: pedí /memoria de nuevo."));
      const res = await this.api.post("/memory/delete", { key });
      return void (await ctx.reply(res.ok ? `🗑 Olvidé «${key}».` : `⚠️ ${res.error}`));
    }

    if (act === CLARIFY_CALLBACK || act === RESUME_CALLBACK) {
      await ctx.answerCallbackQuery();
      await ctx.editMessageReplyMarkup().catch(() => { });
      const id = (ctx.callbackQuery?.data ?? "").split(":")[2] ?? "";
      const res =
        act === CLARIFY_CALLBACK
          ? await this.api.post<MessageReply>("/message/clarify", { id, choice: tag === "t" ? "task" : "new" })
          : await this.api.post<MessageReply>("/session/resume", { id, choice: tag === "r" ? "redo" : tag === "s" ? "skip" : "no", channel: "telegram" });
      if (!res.ok) return void (await ctx.reply(`⚠️ ${res.error}`));
      return void (await this.afterMessage(res.data));
    }

    if (act === AUTO_CONFIRM_CALLBACK) {
      await ctx.answerCallbackQuery();
      await ctx.editMessageReplyMarkup().catch(() => { });
      if (tag !== "y") return void (await ctx.reply("Modo automático sin cambios."));
      const res = await this.api.post("/config", { autoMode: true });
      return void (await ctx.reply(res.ok ? "⚡ Modo automático activado. Desactívalo con /auto off." : `⚠️ ${res.error}`));
    }

    const current = this.current();
    const w = current?.waiting;
    if (!current || !w || tagOf(w) !== tag) {
      await ctx.answerCallbackQuery({ text: "Ya no aplica." });
      return;
    }

    const res = await this.decide(ctx, current.taskId, w, act);
    await ctx.answerCallbackQuery();
    if (res && !res.ok) await ctx.reply(`⚠️ ${res.error}`);
    // Los botones se quitan al llegar el evento de que la espera se resolvió (retirePrompt), no antes: si la API rechazó la decisión siguen vigentes.
  }

  /** Manda a la API la decisión que eligió el botón `act`; `null` si no hay nada que mandar (p. ej. «modificar» solo pide el texto). */
  private async decide(ctx: Context, taskId: string, w: Waiting, act: string): Promise<Awaited<ReturnType<JarvisApi["post"]>> | null> {
    if (act === "cx") return this.api.post("/cancel", { taskId });
    if (w.kind === "question") return null;

    const decision = { taskId, waitId: w.request.id };
    if (w.kind === "list") {
      if (act === "pa") return this.api.post("/confirm-list", decision);
      if (act === "pr") return this.api.post("/reject-list", decision);
      if (act === "pm") {
        this.state.awaitingFeedback = true;
        await ctx.reply("✏️ Escribe los cambios que quieres en la lista.");
      }
      return null;
    }
    if (act === "aa") return this.api.post("/approve", decision);
    if (act === "al" && w.request.canRemember === true) return this.api.post("/approve", { ...decision, remember: true });
    if (act === "ad") return this.api.post("/deny", decision);
    return null;
  }
}
