/**
 * Proveedor nativo `jarvis_multimedia` (`play_media`, `media_control`).
 *
 * Aislado de los demás grupos en `src/tools/` y sin integración aún a D1/D2.
 * Todas las dependencias externas (`playDriver`, `controlDriver`, `platform`) entran por opciones.
 */

import type { ToolCallOptions, ToolProvider } from "../../core/tools/provider.ts";
import { toolFail as fail } from "../../core/tools/result.ts";
import type { ProviderCallResult, ProviderTool } from "../../core/types/provider.ts";
import {
  DEFAULT_MEDIA_CONTROL_TIMEOUT_MS,
  MEDIA_ACTIONS,
  runMediaControl,
  type MediaControlDriver,
} from "./mediaControl.ts";
import {
  DEFAULT_PLAY_MEDIA_TIMEOUT_MS,
  MEDIA_PLATFORMS,
  MEDIA_TYPES,
  runPlayMedia,
  type PlayMediaDriver,
  type YouTubeVideoResolver,
} from "./playMedia.ts";

const MULTIMEDIA_SERVER = "jarvis_multimedia";
const PLAY_MEDIA = "play_media";
const MEDIA_CONTROL = "media_control";

export type { MediaAction, MediaControlDriver, NowPlayingInfo } from "./mediaControl.ts";
export type { MediaPlatform, MediaType, PlayMediaDriver, PlayMediaRequest, YouTubeVideoResolver } from "./playMedia.ts";

// Solo el esquema (tipos, enums y límites): el criterio de cada herramienta y la ayuda de sus parámetros que lee el modelo están en `core/tools/catalog/`.
const PLAY_MEDIA_TOOL: ProviderTool = {
  name: PLAY_MEDIA,
  inputSchema: {
    type: "object",
    properties: {
      query: {
        type: "string",
      },
      platform: {
        type: "string",
        enum: [...MEDIA_PLATFORMS],
      },
      mediaType: {
        type: "string",
        enum: [...MEDIA_TYPES],
      },
    },
    required: ["query"],
    additionalProperties: false,
  },
};

const MEDIA_CONTROL_TOOL: ProviderTool = {
  name: MEDIA_CONTROL,
  inputSchema: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: [...MEDIA_ACTIONS],
      },
      seconds: {
        type: "integer",
      },
      level: {
        type: "integer",
      },
    },
    required: ["action"],
    additionalProperties: false,
  },
};

const TOOLS: readonly ProviderTool[] = [PLAY_MEDIA_TOOL, MEDIA_CONTROL_TOOL];

interface MultimediaProviderOptions {
  readonly playDriver?: PlayMediaDriver;
  readonly youtubeResolver?: YouTubeVideoResolver;
  readonly controlDriver?: MediaControlDriver;
  readonly platform?: NodeJS.Platform;
  readonly playTimeoutMs?: number;
  readonly controlTimeoutMs?: number;
}

export class MultimediaProvider implements ToolProvider {
  readonly name = MULTIMEDIA_SERVER;
  readonly version = "1.0.0";

  private readonly playDriver: PlayMediaDriver | undefined;
  private readonly youtubeResolver: YouTubeVideoResolver | undefined;
  private readonly controlDriver: MediaControlDriver | undefined;
  private readonly platform: NodeJS.Platform;
  private readonly playTimeoutMs: number;
  private readonly controlTimeoutMs: number;

  constructor(options: MultimediaProviderOptions = {}) {
    this.playDriver = options.playDriver;
    this.youtubeResolver = options.youtubeResolver;
    this.controlDriver = options.controlDriver;
    this.platform = options.platform ?? process.platform;
    this.playTimeoutMs = options.playTimeoutMs ?? DEFAULT_PLAY_MEDIA_TIMEOUT_MS;
    this.controlTimeoutMs = options.controlTimeoutMs ?? DEFAULT_MEDIA_CONTROL_TIMEOUT_MS;
  }

  async listTools(): Promise<ProviderTool[]> {
    return [...TOOLS];
  }

  isConnected(): boolean {
    return true;
  }

  async reconnect(): Promise<void> {}

  async callTool(name: string, args: Record<string, unknown>, options: ToolCallOptions = {}): Promise<ProviderCallResult> {
    switch (name) {
      case PLAY_MEDIA:
        return runPlayMedia(
          args,
          {
            driver: this.playDriver,
            youtubeResolver: this.youtubeResolver,
            platform: this.platform,
            defaultTimeoutMs: this.playTimeoutMs,
          },
          { signal: options.signal, timeoutMs: options.timeoutMs },
        );
      case MEDIA_CONTROL:
        return runMediaControl(
          args,
          { driver: this.controlDriver, platform: this.platform, defaultTimeoutMs: this.controlTimeoutMs },
          { signal: options.signal, timeoutMs: options.timeoutMs },
        );
      default:
        return fail(`Unknown tool: '${name}'.`);
    }
  }
}
