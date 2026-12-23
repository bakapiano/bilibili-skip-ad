import type { SettingsTabId, SettingsUiAdapter } from "../types";

export interface NavItemDef {
  readonly id: SettingsTabId;
  readonly label: string;
  readonly sub: string;
  readonly icon: string;
}

export const NAV_ITEMS: readonly NavItemDef[] = [
  {
    id: "general",
    label: "常规与跳过",
    sub: "最常用的识别、跳过、快捷键与外观设置",
    icon: "M3 4.5l5 3.5-5 3.5v-7zm6 0l5 3.5-5 3.5v-7z",
  },
  {
    id: "model",
    label: "AI 模型",
    sub: "配置用于识别字幕广告的模型接口",
    icon: "M8 1.5l1.8 4.2 4.7.4-3.6 3.1 1.1 4.6L8 11.4l-4 2.4 1.1-4.6L1.5 6.1l4.7-.4L8 1.5z",
  },
  {
    id: "shared",
    label: "共享缓存",
    sub: "复用社区已有标记与自定义共享服务",
    icon: "M4.5 12.5h7.2a2.8 2.8 0 0 0 .3-5.6A4 4 0 0 0 4.3 5.7 3.2 3.2 0 0 0 4.5 12.5z",
  },
  {
    id: "asr",
    label: "语音转写",
    sub: "无字幕视频的本地离线或在线接口转写",
    icon: "M8 2a2.5 2.5 0 0 0-2.5 2.5v3a2.5 2.5 0 0 0 5 0v-3A2.5 2.5 0 0 0 8 2zm-4.2 5.5a.7.7 0 0 1 1.4 0 2.8 2.8 0 0 0 5.6 0 .7.7 0 0 1 1.4 0 4.2 4.2 0 0 1-3.5 4.14V13h1.8a.7.7 0 0 1 0 1.4h-5a.7.7 0 0 1 0-1.4h1.8v-1.36a4.2 4.2 0 0 1-3.5-4.14z",
  },
  {
    id: "cache",
    label: "本地记录",
    sub: "查看和管理已缓存的视频广告标记",
    icon: "M3 4.2C3 3 5.2 2 8 2s5 1 5 2.2v7.6C13 13 10.8 14 8 14s-5-1-5-2.2V4.2z",
  },
  {
    id: "pet",
    label: "桌宠挂件",
    sub: "播放器角落的可选陪伴提示",
    icon: "M5 5.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zm6 0a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zm-5.5 5c.7.9 1.6 1.3 2.5 1.3s1.8-.4 2.5-1.3",
  },
];

// Source: extension/icons/link-github.svg (Primer Octicons MIT, Copyright (c) 2026 GitHub Inc.)
export const ICON_GITHUB =
  "M6.766 11.328c-2.063-.25-3.516-1.734-3.516-3.656 0-.781.281-1.625.75-2.188-.203-.515-.172-1.609.063-2.062.625-.078 1.468.25 1.968.703.594-.187 1.219-.281 1.985-.281.765 0 1.39.094 1.953.265.484-.437 1.344-.765 1.969-.687.218.422.25 1.515.046 2.047.5.593.766 1.39.766 2.203 0 1.922-1.453 3.375-3.547 3.64.531.344.89 1.094.89 1.954v1.625c0 .468.391.734.86.547C13.781 14.359 16 11.53 16 8.03 16 3.61 12.406 0 7.984 0 3.563 0 0 3.61 0 8.031a7.88 7.88 0 0 0 5.172 7.422c.422.156.828-.125.828-.547v-1.25c-.219.094-.5.156-.75.156-1.031 0-1.64-.562-2.078-1.609-.172-.422-.36-.672-.719-.719-.187-.015-.25-.093-.25-.187 0-.188.313-.328.625-.328.453 0 .844.281 1.25.86.313.452.64.655 1.031.655s.641-.14 1-.5c.266-.265.47-.5.657-.656";

// Source: extension/icons/link-home.svg (24x24 outline stroke)
export const ICON_HOME = "m3 10 9-7 9 7M5 9v11h5v-6h4v6h5V9";

export function Icon({ path, cls = "bs-icon" }: { path: string; cls?: string }) {
  return (
    <svg class={cls} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d={path} />
    </svg>
  );
}

export function BrandLogo({
  adapter,
  cls,
  size,
}: {
  adapter: Pick<SettingsUiAdapter, "brandIconHtml" | "brandIconSrc">;
  cls: string;
  size: number;
}) {
  if (adapter.brandIconHtml) {
    return (
      <span
        class={cls}
        aria-hidden="true"
        dangerouslySetInnerHTML={{ __html: adapter.brandIconHtml }}
      />
    );
  }
  return (
    <img
      class={cls}
      src={adapter.brandIconSrc || "icons/icon.svg"}
      width={String(size)}
      height={String(size)}
      alt=""
    />
  );
}

export function ToastStatusIcon({ error }: { error: boolean }) {
  return (
    <svg
      class="bs-toast-icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.6"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="8" cy="8" r="6.2" />
      {error ? <path d="M8 4.8v3.7M8 11.1h.01" /> : <path d="M5.4 8.2 7.2 10l3.5-3.8" />}
    </svg>
  );
}
