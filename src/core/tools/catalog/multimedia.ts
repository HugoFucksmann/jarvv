/**
 * Grupo `multimedia` (proveedor nativo `jarvis_multimedia`): reproducir y controlar la reproducción. No dejan nada en el disco y son reversibles: nivel verde.
 */

import { tool, type ToolDefinition } from "./define.ts";

export const MULTIMEDIA_TOOLS: readonly ToolDefinition[] = [
  tool({
    route: "multimedia",
    name: "play_media",
    capability: "PROCESS_CONTROL",
    prompt: {
      criterion: "Play or switch music/video directly on YouTube or Spotify.",
      params: {
        query: "Song or video name, YouTube/Spotify URL, or Spotify URI. Reuses an open YouTube tab if playing.",
        platform: "'auto' (default), 'youtube' or 'spotify'.",
        mediaType: "'auto' (default), 'music' or 'video'.",
      },
    },
    limits: { timeoutMs: 12_000 },
    effects: {
      undo: "ephemeral",
      tier: () => "green", // no deja nada en el disco ni se pierde nada: reproducir es reversible
      disk: "none",
      egress: true,
    },
  }),
  tool({
    route: "multimedia",
    name: "media_control",
    capability: "PROCESS_CONTROL",
    prompt: {
      criterion: "Control playback (pause, skip, seek, now playing) and volume (0..100%).",
      params: {
        action: "Action: play, pause, toggle, next, previous, seek_forward, seek_backward, volume_up, volume_down, set_volume, get_volume, mute, unmute, toggle_mute, now_playing.",
        seconds: "Only for seek_forward and seek_backward: seconds to jump.",
        level: "For set_volume: target 0..100 (required). For volume_up/volume_down: percentage step 1..100 (optional, default 10).",
      },
    },
    behavior: { repeat: "allow" },
    limits: { timeoutMs: 10_000 },
    effects: { undo: "ephemeral", tier: () => "green", disk: "none" },
  }),
];
