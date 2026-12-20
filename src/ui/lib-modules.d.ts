declare module "*/extension/lib/constants.js" {
  export const BUILD_VERSION: string;
}

declare module "*/extension/lib/core.js" {
  export function sharedOrigin(url: string): string;
}

declare module "*/extension/lib/gateway.js" {
  export interface GatewayPresetDef {
    id: string;
    label: string;
    url: string;
    protocol: "openai" | "anthropic";
    defaultModel?: string;
    noKey?: boolean;
  }
  export const GATEWAY_PRESETS: readonly GatewayPresetDef[];
  export function gatewayBase(url: string): string;
  export function gatewayHostPattern(url: string): string;
  export function gatewayConfig(input: Record<string, unknown>): {
    url: string;
    model: string;
    protocol: "openai" | "anthropic";
    noKey: boolean;
    endpoint?: string;
  };
  export function isHttpGateway(url: string): boolean;
  export function validGatewayModel(model: string): boolean;
}

declare module "*/extension/lib/asr-api.js" {
  export interface AsrApiPresetDef {
    id: string;
    label: string;
    url: string;
    protocol: "openai_audio" | "chat_audio";
    defaultModel?: string;
    noKey?: boolean;
  }
  export const ASR_API_PRESETS: readonly AsrApiPresetDef[];
  export function asrApiConfig(input: Record<string, unknown>): {
    url: string;
    model: string;
    protocol: "openai_audio" | "chat_audio";
    noKey: boolean;
  };
}

declare module "*/extension/lib/asr-config.js" {
  export interface ModelSourceDef {
    id: string;
    label: string;
    origins: string[];
  }
  export function modelSource(id: string): ModelSourceDef | undefined;
}

declare module "*/extension/lib/asr-model.js" {
  export class AsrModelCache {
    status(): Promise<{ cached: boolean; bytes?: number }>;
    download(
      onProgress?: (progress: { loaded: number; total: number; message?: string }) => void,
      signal?: AbortSignal,
      sourceId?: string,
    ): Promise<void>;
    remove(): Promise<void>;
  }
}

declare module "*/extension/lib/auto-save.js" {
  export function createAutoSave<TPayload, TResult>(options: {
    save: (payload: TPayload) => Promise<TResult>;
  }): (payload: TPayload, onDone?: (res: TResult) => void) => Promise<TResult>;
}

declare module "*/extension/lib/pet-settings-view.js" {
  export interface PetSettingsBinding {
    load(settings: Record<string, unknown>): void;
    destroy(): void;
  }
  export function bindPetSettings(
    container: HTMLElement,
    options: {
      save: (patch: Record<string, unknown>) => Promise<unknown> | void;
      assets?: {
        enabled: boolean;
        image: string;
        audio: string;
        pressAudio: string;
      };
    },
  ): PetSettingsBinding;
}
