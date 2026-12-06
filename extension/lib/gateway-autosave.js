import { gatewayBase } from "./gateway.js";

// Keep password drafts out of settings messages unless the password itself changed.
export function bindGatewayAutosave(
  get,
  { persist, authorize, current, committed, notify, ready },
) {
  const provider = get("provider");
  const url = get("gateway-url");
  const key = get("gateway-key");
  const model = get("gateway-model");
  const clear = get("clear-gateway-key");
  let tail = Promise.resolve();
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
  async function save(kind) {
    if (!ready()) {
      return;
    }
    const ticket = ++revision;
    try {
      const compatible = provider.value === "compatible";
      const base = compatible ? gatewayBase(url.value) : null;
      const settings = compatible
        ? { modelProvider: "compatible", gatewayUrl: base, gatewayModel: model.value.trim() }
        : { modelProvider: "deepseek" };
      const secret = kind === "key" ? key.value.trim() : "";
      if (kind === "key" && !secret) {
        return;
      }
      const message = {
        settings,
        ...(secret ? { gatewayKey: secret } : {}),
        ...(kind === "clear" ? { clearGatewayKey: true, gatewayBase: base } : {}),
      };
      // Start permission requests inside the gesture, but serialize writes in gesture order.
      const permission =
        base && settings.gatewayModel && kind === "model" ? authorize(base) : Promise.resolve(true);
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
        if (
          kind === "key" &&
          key.value.trim() === secret &&
          url.value.trim() &&
          gatewayBase(url.value) === base
        ) {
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
        notify(error.message, true);
      }
      refresh();
    }
  }
  for (const [element, kind] of [
    [provider, "provider"],
    [url, "url"],
    [key, "key"],
    [model, "model"],
  ]) {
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
