import { AppError, assert } from "./core.js";
import { boundedBody } from "./bilibili.js";
import { gatewayBase, gatewaySecret, validGatewayModel } from "./gateway.js";

// Read the directory before applying a draft; reuse a saved key only for its original base.
export async function listGatewayModels(draft, previous, fetcher, hasPermission) {
  let base;
  try {
    base = gatewayBase(draft?.base);
  } catch (error) {
    throw error instanceof AppError
      ? error
      : new AppError("SETTINGS", error?.message || "请填写网关 Base URL。");
  }
  const protocol = draft?.protocol === "anthropic" ? "anthropic" : "openai";
  const noKey = Boolean(draft?.noKey);
  let key = "";
  if (!noKey) {
    try {
      ({ key } = gatewaySecret(base, draft?.key || "", previous));
    } catch (error) {
      throw error instanceof AppError
        ? error
        : new AppError("SETTINGS", error?.message || "网关 Key 格式异常。");
    }
    assert(key, "KEY", "请为这个网关地址填写专用 API Key。");
  }
  assert(await hasPermission({ base }), "HOST", "没有该网关的站点权限。");
  const headers = { Accept: "application/json" };
  if (protocol === "anthropic") {
    headers["anthropic-version"] = "2023-06-01";
    if (key) {
      headers["x-api-key"] = key;
    }
  } else if (key) {
    headers.Authorization = "Bearer " + key;
  }
  let response;
  try {
    response = await fetcher(base + "/models", {
      method: "GET",
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(10000),
      headers,
    });
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      throw new AppError("TIMEOUT", "获取模型列表超时，请确认服务已启动且网络可达。");
    }
    throw new AppError("GATEWAY_NETWORK", "无法连接到接口地址，请确认服务已启动或检查地址。");
  }
  assert(response.ok, "GATEWAY_HTTP", `模型目录返回 HTTP ${response.status}，请检查地址和 Key。`);
  let list;
  try {
    list = JSON.parse(new TextDecoder().decode(await boundedBody(response)));
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    throw new AppError("GATEWAY_MODELS", "网关返回的模型目录不是有效的 JSON。");
  }
  assert(Array.isArray(list.data), "GATEWAY_MODELS", "网关未返回兼容的模型目录。");
  const models = [];
  const seen = new Set();
  const endpoints = {};
  for (const item of list.data) {
    const id = item?.id;
    if (!validGatewayModel(id) || seen.has(id)) {
      continue;
    }
    seen.add(id);
    models.push(id);
    if (protocol === "openai") {
      const supported = Array.isArray(item.supported_endpoints)
        ? item.supported_endpoints.map((ep) => String(ep).toLowerCase())
        : [];
      const hasResponses = supported.some((ep) => ep === "/responses" || ep.endsWith("/responses"));
      const hasChat = supported.some(
        (ep) => ep === "/chat/completions" || ep.endsWith("/chat/completions"),
      );
      endpoints[id] = hasResponses && !hasChat ? "responses" : "chat";
    }
  }
  return { models, endpoints };
}
