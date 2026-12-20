import { gatewayBase } from "./gateway.js";

// Model IDs are external data. Construct native options, never HTML.
export function bindGatewayPicker(
  get: (id: string) => HTMLElement,
  load: (draft: { base: string; key: string }) => Promise<{ models: string[] }>,
  notify: (message: string, isError?: boolean) => void,
  ready: () => boolean,
  onSelect: () => unknown = () => {},
) {
  const url = get("gateway-url") as HTMLInputElement;
  const key = get("gateway-key") as HTMLInputElement;
  const input = get("gateway-model") as HTMLInputElement;
  const select = get("gateway-choices") as HTMLSelectElement;
  const button = get("list-gateway") as HTMLButtonElement;
  const manual = "!manual";
  let version = 0;
  const option = (value: string, label: string) => {
    const item = select.ownerDocument.createElement("option");
    item.value = value;
    item.textContent = label;
    return item;
  };
  const fill = (ids: string[], selected: string) => {
    select.replaceChildren(
      option("", "请选择模型"),
      ...ids.map((id) => option(id, id)),
      option(manual, "手动填写模型 ID…"),
    );
    select.value = selected;
    input.hidden = selected !== manual;
  };
  function reset(model = "") {
    version++;
    button.disabled = false;
    input.value = model;
    fill(model ? [model] : [], model);
  }
  url.addEventListener("input", () => {
    key.value = "";
    reset();
  });
  key.addEventListener("input", () => reset(input.value));
  select.addEventListener("change", (event) => {
    input.hidden = select.value !== manual;
    input.value = select.value === manual ? "" : select.value;
    if (!input.hidden) {
      input.focus();
    } else if (event.isTrusted && ready()) {
      return onSelect();
    }
  });
  button.addEventListener("click", async (event) => {
    if (!event.isTrusted || !ready() || button.disabled) {
      return;
    }
    const revision = ++version;
    button.disabled = true;
    try {
      const base = gatewayBase(url.value);
      url.value = base;
      const { models } = await load({ base, key: key.value.trim() });
      if (revision !== version) {
        return;
      }
      const chosen = models.includes(input.value) ? input.value : "";
      fill(models, chosen);
      input.value = chosen;
      notify(
        models.length
          ? `已获取 ${models.length} 个模型，选择后自动保存。`
          : "模型目录为空，可手动填写模型 ID。",
      );
    } catch (error) {
      if (revision === version) {
        notify(
          ((error as { message?: string }).message || "读取模型目录失败") + " 可手动填写模型 ID。",
          true,
        );
      }
    } finally {
      if (revision === version) {
        button.disabled = false;
      }
    }
  });
  return { reset };
}
