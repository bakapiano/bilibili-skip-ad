import { gatewayBase } from "./gateway.js";

interface GatewayAutosaveOptions {
  persist: (message: Record<string, unknown>) => Promise<unknown>;
  authorize: (base: string) => Promise<boolean>;
  current: () => { gatewayUrl?: string; hasGatewayKey?: boolean };
  committed: (result: unknown) => void;
  notify: (message: string, isError?: boolean) => void;
  ready: () => boolean;
}

// Keep password drafts out of settings messages unless the password itself changed.
export function bindGatewayAutosave(
  get: (id: string) => HTMLElement,
  { persist, authorize, current, committed, notify, ready }: GatewayAutosaveOptions,
) {
  const provider = get("provider") as HTMLSelectElement;
  const url = get("gateway-url") as HTMLInputElement;
  const key = get("gateway-key") as HTMLInputElement;
  const model = get("gateway-model") as HTMLInputElement;
  const clear = get("clear-gateway-key") as HTMLButtonElement;
  let tail: Promise<unknown> = Promise.resolve();
  let revision = 0;
  let pending = 0;
  function refresh() {
    let matching = false;
    try {
      matching = current().gatewayUrl === gatewayBase(url.value);
    } catch {
      /* incomplete URL */
    }
    clear.disabled = Boolean(
      pending || !matching || !current().hasGatewayKey || provider.value !== "compatible",
    );
  }
  function buildPayload(kind: string) {
    const compatible = provider.value === "compatible";
    const base = compatible ? gatewayBase(url.value) : null;
    const settings = compatible
      ? { modelProvider: "compatible", gatewayUrl: base, gatewayModel: model.value.trim() }
      : { modelProvider: "deepseek" };
    const secret = kind === "key" ? key.value.trim() : "";
    if (kind === "key" && !secret) {
      return null;
    }
    const message = {
      settings,
      ...(secret ? { gatewayKey: secret } : {}),
      ...(kind === "clear" ? { clearGatewayKey: true, gatewayBase: base } : {}),
    };
    const needsAuth = Boolean(base && settings.gatewayModel && kind === "model");
    return { base, secret, message, needsAuth };
  }

  async function save(kind: string) {
    if (!ready()) {
      return;
    }
    const ticket = ++revision;
    try {
      const built = buildPayload(kind);
      if (!built) {
        return;
      }
      const { base, secret, message, needsAuth } = built;
      // Start permission requests inside the gesture, but serialize writes in gesture order.
      const permission = needsAuth ? authorize(base!) : Promise.resolve(true);
      pending++;
      refresh();
      const task = tail.then(async () => {
        if (!(await permission)) {
          throw new Error("未获得网关访问权限。");
        }
        return persist(message);
      });
      tail = task.catch(() => {});
      try {
        const result = await task;
        committed(result);
        const stillSameBase =
          kind === "key" &&
          key.value.trim() === secret &&
          url.value.trim() &&
          gatewayBase(url.value) === base;
        if (stillSameBase) {
          key.value = "";
        }
        if (ticket === revision) {
          notify(kind === "clear" ? "网关 Key 已清除。" : "模型设置已自动保存。");
        }
      } finally {
        pending--;
        refresh();
      }
    } catch (error) {
      if (ticket === revision) {
        notify((error as { message?: string }).message || "保存失败。", true);
      }
      refresh();
    }
  }
  const bindings: Array<[HTMLElement, string]> = [
    [provider, "provider"],
    [url, "url"],
    [key, "key"],
    [model, "model"],
  ];
  for (const [element, kind] of bindings) {
    element.addEventListener("change", (event) => {
      if (event.isTrusted) {
        return save(kind);
      }
    });
  }
  url.addEventListener("input", refresh);
  clear.addEventListener("click", (event) => {
    if (event.isTrusted && !clear.disabled) {
      return save("clear");
    }
  });
  return { refresh, select: () => save("model"), busy: () => pending > 0 };
}
