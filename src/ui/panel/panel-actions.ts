import type { PanelController } from "./panel-controller";
import { createButton, onTrusted, setButtonIconLabel } from "./panel-dom";
import { pendingMarkStart, preciseClock } from "./panel-format";
import type { PanelSettings } from "./panel-types";

interface ErrorAction {
  label: string;
  cls: string;
  onClick: () => void | Promise<void>;
}

function gatewayTargets(c: PanelController, settings: PanelSettings): string[] {
  const hasAsrApi = Boolean(
    settings.asrEnabled && settings.asrProvider === "api" && settings.asrApiUrl,
  );
  const isAsrError = /转写|语音/.test(c.current?.message || "");
  const targets: Array<string | undefined> = [];
  if (isAsrError && hasAsrApi) {
    targets.push(settings.asrApiUrl, settings.gatewayUrl);
  } else {
    targets.push(settings.gatewayUrl, hasAsrApi ? settings.asrApiUrl : undefined);
  }
  return [...new Set(targets.filter((item): item is string => Boolean(item)))];
}

function authorizeAction(c: PanelController, targets: string[], asrOnly: boolean): ErrorAction {
  const authorize = c.adapter.authorizeGateway;
  return {
    label: asrOnly ? "一键授权转写接口" : "一键授权本机网关",
    cls: "primary",
    onClick: async () => {
      try {
        const granted = await authorize?.(targets.length === 1 ? targets[0] : targets);
        if (granted) {
          await c.run("analyze");
          return;
        }
        c.setProblem(
          asrOnly
            ? "未授予转写接口访问权限，请重新允许或前往设置页授权。"
            : "未授予网关访问权限，请重新允许或前往设置页授权。",
        );
        c.render();
      } catch {
        void c.adapter.openOptions();
      }
    },
  };
}

function gatewayPermissionActions(c: PanelController, settings: PanelSettings): ErrorAction[] {
  const hasAsrApi = Boolean(
    settings.asrEnabled && settings.asrProvider === "api" && settings.asrApiUrl,
  );
  const isAsrError = /转写|语音/.test(c.current?.message || "");
  const targets = gatewayTargets(c, settings);
  const asrOnly = targets.length === 1 && hasAsrApi && targets[0] === settings.asrApiUrl;
  const first: ErrorAction =
    c.adapter.authorizeGateway && targets.length
      ? authorizeAction(c, targets, asrOnly)
      : {
          label: isAsrError && hasAsrApi ? "打开设置授权转写接口" : "打开设置授权网关",
          cls: "primary",
          onClick: () => c.adapter.openOptions(),
        };
  return [first, { label: "重试分析", cls: "", onClick: () => c.run("analyze") }];
}

function errorActionsFor(c: PanelController, code: string): ErrorAction[] {
  if (code === "GATEWAY_PERMISSION") {
    return gatewayPermissionActions(c, c.settings());
  }
  if (code === "CONSENT" || code === "KEY") {
    return [
      { label: "打开设置", cls: "primary", onClick: () => c.adapter.openOptions() },
      { label: "重试分析", cls: "", onClick: () => c.run("analyze") },
    ];
  }
  if (code === "NO_SUBTITLE") {
    return [
      { label: "重新读取字幕", cls: "", onClick: () => c.run("refresh") },
      { label: "设置本地转写", cls: "", onClick: () => c.adapter.openOptions() },
    ];
  }
  return [];
}

function hideErrorActions(container: HTMLElement): void {
  container.hidden = true;
  container.replaceChildren();
}

export function renderErrorActions(c: PanelController): void {
  const container = c.maybe("error-actions");
  if (!container) {
    return;
  }
  const code = c.current?.errorCode || "";
  const isErr = !c.problem && c.current?.stage === "error";
  const items = isErr && code ? errorActionsFor(c, code) : [];
  if (!items.length) {
    hideErrorActions(container);
    return;
  }
  const sig = `${code}:${items.map((item) => item.label).join(",")}`;
  if (container.dataset.sig === sig && !container.hidden) {
    return;
  }
  container.dataset.sig = sig;
  container.replaceChildren();
  for (const item of items) {
    const btn = createButton(item.cls, item.label);
    onTrusted(btn, "click", () => {
      void item.onClick();
    });
    container.append(btn);
  }
  container.hidden = false;
}

function updateManualMarkLabel(
  c: PanelController,
  markBtn: HTMLButtonElement,
  pending: number | null,
): void {
  if (pending !== null) {
    setButtonIconLabel(markBtn, "check", `设为终点并保存（起点 ${preciseClock(c.P)(pending)}）`);
    return;
  }
  const hasSegments = Boolean(c.current?.record?.segments?.length);
  setButtonIconLabel(markBtn, "plus", hasSegments ? "标记漏标广告" : "手动标记广告");
}

export function renderManualMark(c: PanelController, available: boolean, busy: boolean): void {
  const box = c.maybe("manual-mark");
  const markBtn = c.maybe<HTMLButtonElement>("mark-range");
  const cancelBtn = c.maybe<HTMLButtonElement>("mark-cancel");
  if (!box || !markBtn || !cancelBtn) {
    return;
  }
  const canMark = available && (c.current?.player?.duration || 0) > 1;
  box.hidden = !canMark;
  markBtn.disabled = busy || !canMark;
  cancelBtn.disabled = busy;
  const pending = pendingMarkStart(c.current);
  const capturing = pending !== null;
  markBtn.classList.toggle("capturing", capturing);
  cancelBtn.hidden = !capturing;
  updateManualMarkLabel(c, markBtn, pending);
  const hintEl = c.maybe("mark-hint");
  if (hintEl) {
    hintEl.textContent = capturing
      ? "已标记起点，播放或拖动进度条后按 ; 或点击上方保存"
      : "快捷键 ; 开始或结束打点";
  }
}
