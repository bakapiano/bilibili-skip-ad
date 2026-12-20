import type { Dispatch, StateUpdater } from "preact/hooks";
import { useCallback, useRef, useState } from "preact/hooks";
import {
  gatewayBase,
  gatewayConfig,
  validGatewayModel,
} from "../../../../extension/lib/gateway.js";
import { formatGatewayTestSuccess } from "../../shared/format";
import type { SettingsUiAdapter, TestResultState } from "../../types";
import {
  IDLE_TEST_RESULT,
  errorMessage,
  resolveDetectedEndpoint,
  resolveSelectedGatewayModel,
} from "./gateway-helpers";
import type { SavePatchFn } from "./useSettingsState";

export interface GatewayProbesDeps {
  adapter: SettingsUiAdapter;
  savePatch: SavePatchFn;
  setNoticeState: (next: { text: string; error: boolean }) => void;
  gatewayUrlRef: { current: HTMLInputElement | null };
  apiKeyInput: string;
  gatewayUrlInput: string;
  gatewayProtocolDraft: "openai" | "anthropic";
  gatewayNoKeyDraft: boolean;
  gatewayKeyInput: string;
  setGatewayKeyInput: Dispatch<StateUpdater<string>>;
  gatewayChoice: string;
  setGatewayChoice: Dispatch<StateUpdater<string>>;
  gatewayModelInput: string;
  setGatewayModelInput: Dispatch<StateUpdater<string>>;
  gatewayEndpoints: Record<string, string>;
  setGatewayEndpoints: Dispatch<StateUpdater<Record<string, string>>>;
  setGatewayModels: Dispatch<StateUpdater<string[]>>;
}

async function authorizeIfNeeded(adapter: SettingsUiAdapter, base: string): Promise<void> {
  if (adapter.authorizeGateway && !(await adapter.authorizeGateway(base))) {
    throw new Error("未获得该接口地址的访问权限");
  }
}

async function runListModels(deps: GatewayProbesDeps): Promise<void> {
  const base = gatewayBase(deps.gatewayUrlRef.current?.value ?? deps.gatewayUrlInput);
  await authorizeIfNeeded(deps.adapter, base);
  const data = await deps.adapter.listGatewayModels?.({
    base,
    key: deps.gatewayNoKeyDraft ? "" : deps.gatewayKeyInput.trim(),
    protocol: deps.gatewayProtocolDraft,
    noKey: deps.gatewayNoKeyDraft,
  });
  const models = Array.isArray(data?.models) ? data.models : [];
  const endpoints = data?.endpoints && typeof data.endpoints === "object" ? data.endpoints : {};
  deps.setGatewayModels(models);
  deps.setGatewayEndpoints(endpoints);
  if (models.includes(deps.gatewayModelInput)) {
    deps.setGatewayChoice(deps.gatewayModelInput);
  } else {
    deps.setGatewayChoice("");
    deps.setGatewayModelInput("");
  }
  deps.setNoticeState({
    text: models.length ? `已获取 ${models.length} 个可用模型` : "接口未返回模型列表，可手动填写",
    error: false,
  });
}

async function runTestGateway(deps: GatewayProbesDeps): Promise<string> {
  const base = gatewayBase(deps.gatewayUrlRef.current?.value ?? deps.gatewayUrlInput);
  const selectedModel = resolveSelectedGatewayModel(deps.gatewayChoice, deps.gatewayModelInput);
  if (!validGatewayModel(selectedModel)) {
    throw new Error("请先选择或填写有效的模型 ID");
  }
  await authorizeIfNeeded(deps.adapter, base);
  if (!deps.adapter.testGateway) {
    throw new Error("当前环境暂不支持连接测试");
  }
  const detectedEndpoint = resolveDetectedEndpoint(
    deps.gatewayProtocolDraft,
    deps.gatewayEndpoints,
    selectedModel,
  );
  const draftKey = deps.gatewayNoKeyDraft ? "" : deps.gatewayKeyInput.trim();
  const data = await deps.adapter.testGateway({
    provider: "compatible",
    base,
    protocol: deps.gatewayProtocolDraft,
    model: selectedModel,
    noKey: deps.gatewayNoKeyDraft,
    endpoint: detectedEndpoint,
    ...(draftKey ? { key: draftKey } : {}),
  });
  const ep = data?.endpoint;
  if (deps.gatewayProtocolDraft === "openai" && (ep === "chat" || ep === "responses")) {
    deps.setGatewayEndpoints((prev) => ({ ...prev, [selectedModel]: ep }));
  }
  return formatGatewayTestSuccess(data);
}

async function runCommitModel(deps: GatewayProbesDeps, modelId: string): Promise<void> {
  const cleanModel = String(modelId || "").trim();
  if (!validGatewayModel(cleanModel)) {
    throw new Error("请填写有效的模型 ID");
  }
  const base = gatewayBase(deps.gatewayUrlRef.current?.value ?? deps.gatewayUrlInput);
  await authorizeIfNeeded(deps.adapter, base);
  const draftKey = deps.gatewayNoKeyDraft ? "" : deps.gatewayKeyInput.trim();
  const detectedEndpoint = resolveDetectedEndpoint(
    deps.gatewayProtocolDraft,
    deps.gatewayEndpoints,
    cleanModel,
  );
  await deps.savePatch(
    "gatewayModel",
    async () => {
      gatewayConfig({
        modelProvider: "compatible",
        gatewayUrl: base,
        gatewayModel: cleanModel,
        gatewayProtocol: deps.gatewayProtocolDraft,
        gatewayNoKey: deps.gatewayNoKeyDraft,
        gatewayEndpoint: detectedEndpoint,
      });
      return {
        settings: {
          modelProvider: "compatible",
          gatewayUrl: base,
          gatewayModel: cleanModel,
          gatewayProtocol: deps.gatewayProtocolDraft,
          gatewayNoKey: deps.gatewayNoKeyDraft,
          gatewayEndpoint: detectedEndpoint,
          consent: true,
        },
        ...(draftKey ? { gatewayKey: draftKey, gatewayBase: base } : {}),
      };
    },
    () => {
      if (draftKey) {
        deps.setGatewayKeyInput("");
      }
      deps.setNoticeState({ text: "", error: false });
    },
  );
}

export function useGatewayProbes(deps: GatewayProbesDeps) {
  const gatewayListingRef = useRef(false);
  const deepseekTestingRef = useRef(false);
  const gatewayTestingRef = useRef(false);

  const [gatewayListing, setGatewayListing] = useState(false);
  const [deepseekTesting, setDeepseekTesting] = useState(false);
  const [deepseekTestResult, setDeepseekTestResult] = useState<TestResultState>(IDLE_TEST_RESULT);
  const [gatewayTesting, setGatewayTesting] = useState(false);
  const [gatewayTestResult, setGatewayTestResult] = useState<TestResultState>(IDLE_TEST_RESULT);

  const handleListGatewayModels = useCallback(
    async (event: Event) => {
      if (!event.isTrusted || gatewayListing) {
        return;
      }
      gatewayListingRef.current = true;
      setGatewayListing(true);
      deps.setNoticeState({ text: "", error: false });
      try {
        await runListModels(deps);
      } catch (error) {
        deps.setNoticeState({ text: errorMessage(error, "获取模型列表失败"), error: true });
      } finally {
        gatewayListingRef.current = false;
        setGatewayListing(false);
      }
    },
    [deps, gatewayListing],
  );

  const handleTestDeepSeek = useCallback(
    async (event: Event) => {
      if (!event.isTrusted || deepseekTestingRef.current) {
        return;
      }
      deepseekTestingRef.current = true;
      setDeepseekTesting(true);
      setDeepseekTestResult({ status: "testing", text: "正在用示例广告测试识别…" });
      try {
        if (!deps.adapter.testGateway) {
          throw new Error("当前环境暂不支持连接测试");
        }
        const draftKey = deps.apiKeyInput.trim();
        const data = await deps.adapter.testGateway({
          provider: "deepseek",
          ...(draftKey ? { key: draftKey } : {}),
        });
        setDeepseekTestResult({ status: "ok", text: formatGatewayTestSuccess(data) });
      } catch (error) {
        setDeepseekTestResult({
          status: "error",
          text: errorMessage(error, "DeepSeek 识别测试失败"),
        });
      } finally {
        deepseekTestingRef.current = false;
        setDeepseekTesting(false);
      }
    },
    [deps.adapter, deps.apiKeyInput],
  );

  const handleTestGateway = useCallback(
    async (event: Event) => {
      if (!event.isTrusted || gatewayTestingRef.current) {
        return;
      }
      gatewayTestingRef.current = true;
      setGatewayTesting(true);
      setGatewayTestResult({ status: "testing", text: "正在用示例广告测试识别…" });
      try {
        const text = await runTestGateway(deps);
        setGatewayTestResult({ status: "ok", text });
      } catch (error) {
        setGatewayTestResult({ status: "error", text: errorMessage(error, "接口识别测试失败") });
      } finally {
        gatewayTestingRef.current = false;
        setGatewayTesting(false);
      }
    },
    [deps],
  );

  const commitGatewayModel = useCallback(
    (modelId: string) => runCommitModel(deps, modelId),
    [deps],
  );

  return {
    gatewayListing,
    deepseekTesting,
    deepseekTestResult,
    setDeepseekTestResult,
    gatewayTesting,
    gatewayTestResult,
    setGatewayTestResult,
    handleListGatewayModels,
    handleTestDeepSeek,
    handleTestGateway,
    commitGatewayModel,
    isProbing: () =>
      gatewayListingRef.current || deepseekTestingRef.current || gatewayTestingRef.current,
  };
}
