import type { Dispatch, StateUpdater } from "preact/hooks";
import { useCallback, useRef, useState } from "preact/hooks";
import { asrApiConfig } from "../../../../extension/lib/asr-api.js";
import { gatewayBase, validGatewayModel } from "../../../../extension/lib/gateway.js";
import { formatAsrTestSuccess } from "../../shared/format";
import type { SettingsUiAdapter, TestResultState } from "../../types";
import {
  IDLE_TEST_RESULT,
  MANUAL_MODEL_VALUE,
  errorMessage,
  resolveSelectedGatewayModel,
} from "./gateway-helpers";
import type { SavePatchFn } from "./useSettingsState";

export interface AsrProbesDeps {
  adapter: SettingsUiAdapter;
  savePatch: SavePatchFn;
  setNoticeState: (next: { text: string; error: boolean }) => void;
  asrApiUrlRef: { current: HTMLInputElement | null };
  asrApiUrlInput: string;
  asrApiProtocolDraft: "openai_audio" | "chat_audio";
  asrApiNoKeyDraft: boolean;
  asrApiKeyInput: string;
  setAsrApiKeyInput: Dispatch<StateUpdater<string>>;
  asrApiChoice: string;
  setAsrApiChoice: Dispatch<StateUpdater<string>>;
  asrApiModelInput: string;
  setAsrApiModelInput: Dispatch<StateUpdater<string>>;
  setAsrApiModels: Dispatch<StateUpdater<string[]>>;
}

async function authorizeAsrIfNeeded(adapter: SettingsUiAdapter, base: string): Promise<void> {
  const authorize = adapter.authorizeAsrGateway || adapter.authorizeGateway;
  if (authorize && !(await authorize(base))) {
    throw new Error("未获得该转写接口地址的访问权限");
  }
}

async function runListAsrModels(deps: AsrProbesDeps): Promise<void> {
  const base = gatewayBase(deps.asrApiUrlRef.current?.value ?? deps.asrApiUrlInput);
  await authorizeAsrIfNeeded(deps.adapter, base);
  if (!deps.adapter.listAsrModels) {
    throw new Error("当前环境暂不支持拉取转写模型列表");
  }
  const data = await deps.adapter.listAsrModels({
    base,
    key: deps.asrApiNoKeyDraft ? "" : deps.asrApiKeyInput.trim(),
    noKey: deps.asrApiNoKeyDraft,
  });
  const models = Array.isArray(data?.models) ? data.models : [];
  deps.setAsrApiModels(models);
  if (models.includes(deps.asrApiModelInput)) {
    deps.setAsrApiChoice(deps.asrApiModelInput);
  } else if (models.length === 0) {
    deps.setAsrApiChoice(MANUAL_MODEL_VALUE);
  } else {
    deps.setAsrApiChoice("");
    deps.setAsrApiModelInput("");
  }
  deps.setNoticeState({
    text: models.length
      ? `已获取 ${models.length} 个可用模型（转写模型已置顶）`
      : "接口未返回模型列表，可手动填写模型名",
    error: false,
  });
}

async function runTestAsrApi(deps: AsrProbesDeps): Promise<string> {
  const base = gatewayBase(deps.asrApiUrlRef.current?.value ?? deps.asrApiUrlInput);
  const selectedModel = resolveSelectedGatewayModel(deps.asrApiChoice, deps.asrApiModelInput);
  if (!validGatewayModel(selectedModel)) {
    throw new Error("请先选择或填写有效的转写模型名");
  }
  await authorizeAsrIfNeeded(deps.adapter, base);
  if (!deps.adapter.testAsrApi) {
    throw new Error("当前环境暂不支持转写测试");
  }
  const draftKey = deps.asrApiNoKeyDraft ? "" : deps.asrApiKeyInput.trim();
  const data = await deps.adapter.testAsrApi({
    base,
    protocol: deps.asrApiProtocolDraft,
    model: selectedModel,
    noKey: deps.asrApiNoKeyDraft,
    ...(draftKey ? { key: draftKey } : {}),
  });
  return formatAsrTestSuccess(data);
}

async function runCommitAsrModel(deps: AsrProbesDeps, modelId: string): Promise<void> {
  const cleanModel = String(modelId || "").trim();
  if (!validGatewayModel(cleanModel)) {
    throw new Error("请填写有效的转写模型名");
  }
  const base = gatewayBase(deps.asrApiUrlRef.current?.value ?? deps.asrApiUrlInput);
  await authorizeAsrIfNeeded(deps.adapter, base);
  const draftKey = deps.asrApiNoKeyDraft ? "" : deps.asrApiKeyInput.trim();
  await deps.savePatch(
    "asrApiModel",
    async () => {
      asrApiConfig({
        asrProvider: "api",
        asrApiUrl: base,
        asrApiProtocol: deps.asrApiProtocolDraft,
        asrApiModel: cleanModel,
        asrApiNoKey: deps.asrApiNoKeyDraft,
      });
      return {
        settings: {
          asrProvider: "api",
          asrApiUrl: base,
          asrApiProtocol: deps.asrApiProtocolDraft,
          asrApiModel: cleanModel,
          asrApiNoKey: deps.asrApiNoKeyDraft,
        },
        ...(draftKey ? { asrApiKey: draftKey, asrApiBase: base } : {}),
      };
    },
    () => {
      if (draftKey) {
        deps.setAsrApiKeyInput("");
      }
      deps.setNoticeState({ text: "", error: false });
    },
  );
}

export function useAsrProbes(deps: AsrProbesDeps) {
  const asrListingRef = useRef(false);
  const asrTestingRef = useRef(false);

  const [asrListing, setAsrListing] = useState(false);
  const [asrTesting, setAsrTesting] = useState(false);
  const [asrTestResult, setAsrTestResult] = useState<TestResultState>(IDLE_TEST_RESULT);

  const handleListAsrModels = useCallback(
    async (event: Event) => {
      if (!event.isTrusted || asrListing) {
        return;
      }
      asrListingRef.current = true;
      setAsrListing(true);
      deps.setNoticeState({ text: "", error: false });
      try {
        await runListAsrModels(deps);
      } catch (error) {
        deps.setNoticeState({ text: errorMessage(error, "获取转写模型列表失败"), error: true });
      } finally {
        asrListingRef.current = false;
        setAsrListing(false);
      }
    },
    [asrListing, deps],
  );

  const handleTestAsrApi = useCallback(
    async (event: Event) => {
      if (!event.isTrusted || asrTestingRef.current) {
        return;
      }
      asrTestingRef.current = true;
      setAsrTesting(true);
      setAsrTestResult({ status: "testing", text: "正在发送示例语音测试转写…" });
      try {
        const text = await runTestAsrApi(deps);
        setAsrTestResult({ status: "ok", text });
      } catch (error) {
        setAsrTestResult({ status: "error", text: errorMessage(error, "转写接口测试失败") });
      } finally {
        asrTestingRef.current = false;
        setAsrTesting(false);
      }
    },
    [deps],
  );

  const commitAsrModel = useCallback((modelId: string) => runCommitAsrModel(deps, modelId), [deps]);

  return {
    asrListing,
    asrTesting,
    asrTestResult,
    setAsrTestResult,
    handleListAsrModels,
    handleTestAsrApi,
    commitAsrModel,
    isProbing: () => asrListingRef.current || asrTestingRef.current,
  };
}
