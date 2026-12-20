import { MAX_BYTES } from "./constants.js";
import { asrTestSamplePcm } from "./asr-test-sample.js";
import { AppError, assert } from "./core.js";
import { boundedBody } from "./bilibili.js";
import { gatewayBase, gatewaySecret, validGatewayModel } from "./gateway.js";
import {
  OPENAI_AUDIO_FORMATS,
  getCachedChatAudioIndex,
  getCachedFormatIndex,
  setCachedChatAudioIndex,
  setCachedFormatIndex,
  sortAsrModels
} from "./asr-api-presets.js";
import {
  buildMultipartBody,
  bytesToBase64,
  cleanTranscriptText,
  encodeWav16kMono,
  extractChatAudioText,
  readErrorText
} from "./asr-api-audio.js";
function resolveAsrBase(rawBase) {
  try {
    return gatewayBase(rawBase);
  } catch (error) {
    throw error instanceof AppError ? error : new AppError(
      "SETTINGS",
      error?.message || "请填写语音转写接口 Base URL。"
    );
  }
}
function resolveAsrKey(base, rawKey, previousSecret) {
  try {
    return gatewaySecret(base, rawKey, previousSecret).key;
  } catch (error) {
    throw error instanceof AppError ? error : new AppError(
      "SETTINGS",
      error?.message || "语音转写 API Key 格式异常。"
    );
  }
}
function mapProbeNetworkError(error, timeoutMessage) {
  if (error instanceof AppError) {
    throw error;
  }
  const errName = error?.name;
  if (errName === "TimeoutError" || errName === "AbortError") {
    throw new AppError("TIMEOUT", timeoutMessage);
  }
  throw new AppError("ASR_API_NETWORK", "无法连接到语音转写接口地址，请确认服务已启动或检查地址。");
}
async function listAsrApiModels(draft, previousSecret, fetcher, hasPermission) {
  const base = resolveAsrBase(draft?.base);
  const noKey = Boolean(draft?.noKey);
  let key = "";
  if (!noKey) {
    key = resolveAsrKey(base, draft?.key || "", previousSecret);
    assert(key, "KEY", "请为这个语音转写接口填写 API Key。");
  }
  assert(await hasPermission({ base }), "HOST", "没有该语音转写接口的站点权限。");
  const headers = { Accept: "application/json" };
  if (key) {
    headers.Authorization = `Bearer ${key}`;
  }
  let response;
  try {
    response = await fetcher(`${base}/models`, {
      method: "GET",
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(1e4),
      headers
    });
  } catch (error) {
    mapProbeNetworkError(error, "获取语音模型列表超时，请确认服务已启动且网络可达。");
  }
  assert(
    response.ok,
    "ASR_API_HTTP",
    `语音模型目录返回 HTTP ${response.status}，请检查地址和 Key。`
  );
  let list;
  try {
    list = JSON.parse(
      new TextDecoder().decode(await boundedBody(response, MAX_BYTES))
    );
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    throw new AppError("ASR_API_MODELS", "语音转写接口返回的模型目录不是有效的 JSON。");
  }
  assert(Array.isArray(list?.data), "ASR_API_MODELS", "语音转写接口未返回兼容的模型目录。");
  const seen = /* @__PURE__ */ new Set();
  const models = [];
  for (const item of list.data) {
    const id = item?.id;
    if (!validGatewayModel(id) || seen.has(id)) {
      continue;
    }
    seen.add(id);
    models.push(id);
  }
  return { models: sortAsrModels(models) };
}
function formatProbeTranscript(rawText) {
  const cleaned = cleanTranscriptText(rawText);
  assert(
    cleaned.length > 0,
    "ASR_API_OUTPUT",
    "语音转写接口返回空文本，请确认所选模型支持语音识别。"
  );
  const clipped = cleaned.length > 40 ? `${cleaned.slice(0, 40)}…` : cleaned;
  return { text: clipped, detail: `转写结果：${clipped}` };
}
function extractOpenAiAudioProbeText(parsed) {
  if (Array.isArray(parsed?.segments) && parsed.segments.length > 0) {
    const joined = parsed.segments.map((seg) => cleanTranscriptText(seg?.text)).filter(Boolean).join(" ");
    if (joined) {
      return joined;
    }
  }
  return typeof parsed?.text === "string" ? parsed.text : "";
}
function throwProbeHttpError(lastStatus) {
  if (lastStatus === 401 || lastStatus === 403) {
    throw new AppError("KEY", `语音转写接口认证失败（HTTP ${lastStatus}），请检查 API Key。`);
  }
  throw new AppError(
    "ASR_API_HTTP",
    `语音转写接口返回 HTTP ${lastStatus}，请检查地址、Key 和模型名。`
  );
}
async function probeChatAudio({ base, model, key, wav, get, started }) {
  const rawBase64 = bytesToBase64(wav);
  const payloads = [`data:audio/wav;base64,${rawBase64}`, rawBase64];
  const startIndex = getCachedChatAudioIndex(base, model);
  let lastStatus = 0;
  for (let i = startIndex; i < payloads.length; i++) {
    const headers = {
      Accept: "application/json",
      "Content-Type": "application/json"
    };
    if (key) {
      headers.Authorization = `Bearer ${key}`;
    }
    let response;
    try {
      response = await get(`${base}/chat/completions`, {
        method: "POST",
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.timeout(3e4),
        headers,
        body: JSON.stringify({
          model,
          messages: [
            {
              role: "user",
              content: [{ type: "input_audio", input_audio: { data: payloads[i], format: "wav" } }]
            }
          ],
          stream: false
        })
      });
    } catch (error) {
      mapProbeNetworkError(error, "语音转写接口测试超时，请确认服务已启动且网络可达。");
    }
    if (response.ok) {
      setCachedChatAudioIndex(base, model, i);
      let parsed;
      try {
        parsed = JSON.parse(
          new TextDecoder().decode(await boundedBody(response, MAX_BYTES))
        );
      } catch (error) {
        if (error instanceof AppError) {
          throw error;
        }
        throw new AppError("ASR_API_OUTPUT", "语音转写接口返回的 JSON 格式异常。");
      }
      assert(
        Array.isArray(parsed?.choices) && parsed.choices.length > 0,
        "ASR_API_OUTPUT",
        "语音转写接口返回了不兼容的响应格式。"
      );
      const { text, detail } = formatProbeTranscript(extractChatAudioText(parsed));
      return {
        ok: true,
        elapsedMs: Math.max(1, Math.round(performance.now() - started)),
        model,
        protocol: "chat_audio",
        text,
        detail
      };
    }
    lastStatus = response.status;
    if ((response.status === 400 || response.status === 422) && i === 0) {
      await readErrorText(response);
      setCachedChatAudioIndex(base, model, 1);
      continue;
    }
    break;
  }
  throwProbeHttpError(lastStatus);
}
function parseOpenAiProbeText(rawText, responseFormat) {
  if (responseFormat) {
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      throw new AppError("ASR_API_OUTPUT", "语音转写接口返回的 JSON 格式异常。");
    }
    assert(
      parsed && typeof parsed === "object" && (typeof parsed.text === "string" || Array.isArray(parsed.segments)),
      "ASR_API_OUTPUT",
      "语音转写接口返回了不兼容的响应格式。"
    );
    return extractOpenAiAudioProbeText(parsed);
  }
  try {
    const parsed = JSON.parse(rawText);
    if (parsed && typeof parsed === "object") {
      return extractOpenAiAudioProbeText(parsed);
    }
  } catch {
  }
  return rawText;
}
async function probeOpenAiAudio({ base, model, key, wav, get, started }) {
  const startIndex = getCachedFormatIndex(base, model);
  let lastStatus = 0;
  for (let i = startIndex; i < OPENAI_AUDIO_FORMATS.length; i++) {
    const responseFormat = OPENAI_AUDIO_FORMATS[i];
    const fields = [["model", model]];
    if (responseFormat) {
      fields.push(["response_format", responseFormat]);
    }
    const { body, contentType } = buildMultipartBody(fields, {
      name: "file",
      filename: "probe.wav",
      contentType: "audio/wav",
      data: wav
    });
    const headers = {
      Accept: "application/json",
      "Content-Type": contentType
    };
    if (key) {
      headers.Authorization = `Bearer ${key}`;
    }
    let response;
    try {
      response = await get(`${base}/audio/transcriptions`, {
        method: "POST",
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.timeout(3e4),
        headers,
        body
      });
    } catch (error) {
      mapProbeNetworkError(error, "语音转写接口测试超时，请确认服务已启动且网络可达。");
    }
    if (response.ok) {
      setCachedFormatIndex(base, model, i);
      const rawText = new TextDecoder().decode(await boundedBody(response, MAX_BYTES));
      const { text, detail } = formatProbeTranscript(parseOpenAiProbeText(rawText, responseFormat));
      return {
        ok: true,
        elapsedMs: Math.max(1, Math.round(performance.now() - started)),
        model,
        protocol: "openai_audio",
        responseFormat: responseFormat || "default",
        text,
        detail
      };
    }
    lastStatus = response.status;
    if ((response.status === 400 || response.status === 422) && i < OPENAI_AUDIO_FORMATS.length - 1) {
      const snippet = await readErrorText(response);
      if (i === 0 || /response_format|format/i.test(snippet)) {
        setCachedFormatIndex(base, model, i + 1);
        continue;
      }
    }
    break;
  }
  throwProbeHttpError(lastStatus);
}
async function testAsrApiConnection(draft, previousSecret, fetcher, hasPermission) {
  const get = fetcher.bind(globalThis);
  const started = performance.now();
  const base = resolveAsrBase(draft?.base);
  const model = String(draft?.model || "").trim();
  assert(validGatewayModel(model), "SETTINGS", "请先选择或填写有效的转写模型名。");
  const protocol = draft?.protocol === "chat_audio" ? "chat_audio" : "openai_audio";
  const noKey = Boolean(draft?.noKey);
  let key = "";
  if (!noKey) {
    key = resolveAsrKey(
      base,
      typeof draft?.key === "string" ? draft.key.trim() : "",
      previousSecret
    );
    assert(key, "KEY", "请为这个语音转写接口填写 API Key，或开启免 Key 模式。");
  }
  assert(await hasPermission({ base }), "HOST", "没有该语音转写接口的站点权限。");
  const wav = encodeWav16kMono(asrTestSamplePcm(), 16e3);
  const ctx = { base, model, key, wav, get, started };
  return protocol === "chat_audio" ? probeChatAudio(ctx) : probeOpenAiAudio(ctx);
}
export {
  listAsrApiModels,
  testAsrApiConnection
};
