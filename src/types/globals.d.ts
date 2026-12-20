import type { PanelAdapter, PanelState, RuntimeMessage, RuntimeResponse } from "./domain.js";

export interface GMInfo {
  scriptHandler?: string;
  version?: string;
  script?: {
    version?: string;
    name?: string;
  };
}

export interface GMXmlHttpRequestDetails {
  method?: string;
  url: string;
  headers?: Record<string, string>;
  data?: string | Blob | ArrayBuffer | FormData;
  responseType?: "text" | "json" | "arraybuffer" | "blob";
  redirect?: "error" | "follow";
  timeout?: number;
  anonymous?: boolean;
  fetch?: boolean;
  onprogress?: (event: { loaded: number; total?: number }) => void;
  onload?: (response: GMXmlHttpRequestResponse) => void;
  onerror?: (error: unknown) => void;
  ontimeout?: () => void;
  onabort?: () => void;
}

export interface GMXmlHttpRequestResponse {
  status: number;
  statusText: string;
  responseHeaders: string;
  responseText: string;
  response: unknown;
  finalUrl?: string;
}

export interface GMXmlHttpRequestControl extends PromiseLike<GMXmlHttpRequestResponse> {
  abort?: () => void;
}

export interface GMApi {
  info: GMInfo;
  getValue: <T = unknown>(key: string, defaultValue?: T) => Promise<T>;
  setValue: (key: string, value: unknown) => Promise<void>;
  deleteValue: (key: string) => Promise<void>;
  listValues: () => Promise<string[]>;
  getResourceUrl: (name: string) => Promise<string>;
  xmlHttpRequest: (details: GMXmlHttpRequestDetails) => GMXmlHttpRequestControl;
  registerMenuCommand: (name: string, callback: () => void) => Promise<string | number>;
  unregisterMenuCommand: (id: string | number) => Promise<void> | void;
  addValueChangeListener: (
    key: string,
    callback: (key: string, oldValue: unknown, newValue: unknown, remote: boolean) => void,
  ) => Promise<string | number>;
  removeValueChangeListener: (id: string | number) => Promise<void> | void;
}

export interface BiliSkipContentController {
  control: (data: Record<string, unknown>) => PanelState;
  observe: (listener: (state: PanelState) => void) => () => void;
  destroy: () => void;
}

export interface BiliSkipContentOptions {
  hostId: string;
  request: (payload: RuntimeMessage) => Promise<RuntimeResponse>;
  subscribe: (listener: (data: RuntimeMessage) => void) => () => void;
}

export interface BiliSkipPlayerPanelHandle {
  open: (showSettings?: boolean) => Promise<void> | void;
  close: () => void;
  sync: () => void;
  destroy: () => void;
}

export interface BiliSkipPlayerPanelOptions {
  id: string;
  mount: (root: ShadowRoot) => {
    destroy: () => void;
    showSettings?: () => void;
    ready?: Promise<void>;
  };
  extraHtml?: string;
  extraCss?: string;
  enabled?: () => boolean;
}

export interface BiliSkipPlayerAssetsMap {
  readonly css: string;
  readonly brandIcon: string;
  readonly playerIcon: string;
  readonly homeIcon: string;
  readonly githubIcon: string;
  readonly [key: string]: string;
}

declare global {
  const GM: GMApi;

  // Classic-script global bridges shared between Chrome content scripts & Userscript bundle
  var __biliskipV1: { destroy: () => void } | undefined;
  var BiliSkipPlayer: Record<string, unknown> | undefined;
  var BiliSkipTimeline: ((options: Record<string, unknown>) => unknown) | undefined;
  var BiliSkipContent: ((options: BiliSkipContentOptions) => BiliSkipContentController) | undefined;
  var BiliSkipPopup: ((adapter: PanelAdapter) => () => void) | undefined;
  var BiliSkipPlayerAssets: BiliSkipPlayerAssetsMap | undefined;
  var BiliSkipPlayerPanel:
    ((options: BiliSkipPlayerPanelOptions) => BiliSkipPlayerPanelHandle) | undefined;
  var BiliSkipNotice:
    | ((options: {
        observe: BiliSkipContentController["observe"];
        control: BiliSkipContentController["control"];
        openOptions: () => void | Promise<void>;
        id: string;
      }) => { destroy: () => void })
    | undefined;
  var BiliSkipPet:
    | ((options: {
        observe: BiliSkipContentController["observe"];
        openPanel: () => void | Promise<void>;
        id: string;
      }) => { destroy: () => void })
    | undefined;
  var BiliSkipPetState: Record<string, unknown> | undefined;
  var BiliSkipPetAssets: Record<string, unknown> | undefined;
}
