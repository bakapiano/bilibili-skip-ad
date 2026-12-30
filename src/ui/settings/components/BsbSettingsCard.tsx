import type { JSX } from "preact";
import { useCallback, useEffect, useState } from "preact/hooks";
import {
  DEFAULT_BSB_SERVER,
  DEFAULT_BSB_SERVERS,
  generateBsbUserId,
  validBsbUserId,
} from "../../../core/bsb.js";
import type { SettingsModel, SettingsUiAdapter } from "../../types";
import type { SavePatchFn } from "../hooks/useSettingsState";

interface ServerOption {
  url: string;
  label: string;
  mode?: string;
}

export interface BsbSettingsCardProps {
  isDrawer: boolean;
  adapter: SettingsUiAdapter;
  settings: SettingsModel;
  readyRef: { current: boolean };
  onToggle: (field: string) => (event: Event) => void;
  savePatch: SavePatchFn;
  setNoticeState?: (next: { text: string; error: boolean }) => void;
}

function normalizeOptions(raw: unknown, currentUrl: string): ServerOption[] {
  const list = Array.isArray(raw) ? raw : [];
  const seen = new Set<string>();
  const options: ServerOption[] = [];
  for (const item of [...list, ...DEFAULT_BSB_SERVERS]) {
    const entry = item as { url?: string; label?: string; mode?: string };
    if (!entry?.url || seen.has(entry.url)) {
      continue;
    }
    seen.add(entry.url);
    options.push({
      url: entry.url,
      label: String(entry.label || entry.url).replaceAll("·", " "),
      mode: entry.mode,
    });
  }
  if (currentUrl && !seen.has(currentUrl)) {
    options.unshift({ url: currentUrl, label: `${currentUrl} (当前节点)` });
  }
  return options;
}

function BsbNodeSelectField({
  isDrawer,
  adapter,
  readyRef,
  currentUrl,
  servers,
  granted,
  loadingList,
  savePatch,
  onCheckPerm,
  onAuthorize,
  onRefresh,
}: {
  isDrawer: boolean;
  adapter: SettingsUiAdapter;
  readyRef: { current: boolean };
  currentUrl: string;
  servers: ServerOption[];
  granted: boolean | null;
  loadingList: boolean;
  savePatch: SavePatchFn;
  onCheckPerm: (origin: string) => void;
  onAuthorize: () => void;
  onRefresh: () => void;
}): JSX.Element {
  const showAuth = !isDrawer && Boolean(adapter.authorizeBsb) && granted !== null;
  return (
    <div class="bs-field" style={{ paddingTop: "8px" }}>
      <div class="bs-field-head">
        <label for={isDrawer ? "setting-bsbServerUrl" : "bsb-server-url"}>空降助手节点</label>
        <div class="bs-bsb-inline">
          {showAuth ? (
            <button
              id="bsb-authorize"
              type="button"
              class={`bs-btn bs-btn-sm${granted ? " bs-btn-ghost" : ""}`}
              onClick={(e) => {
                if (e.isTrusted) {
                  onAuthorize();
                }
              }}
            >
              {granted ? "已授权直连" : "授权该节点"}
            </button>
          ) : null}
          <button
            id={isDrawer ? "setting-bsbRefresh" : "bsb-refresh-servers"}
            type="button"
            class="bs-btn bs-btn-sm bs-btn-ghost"
            disabled={loadingList || !adapter.listBsbServers}
            onClick={(e) => {
              if (e.isTrusted) {
                onRefresh();
              }
            }}
          >
            {loadingList ? "刷新中…" : "刷新节点"}
          </button>
        </div>
      </div>
      <select
        id={isDrawer ? "setting-bsbServerUrl" : "bsb-server-url"}
        class="bs-select"
        value={currentUrl}
        onChange={(e) => {
          if (!e.isTrusted || !readyRef.current) {
            return;
          }
          const nextUrl = e.currentTarget.value;
          void savePatch("bsbServerUrl", async () => ({ settings: { bsbServerUrl: nextUrl } }));
          onCheckPerm(nextUrl);
        }}
      >
        {servers.map((node) => (
          <option key={node.url} value={node.url}>
            {node.label}
          </option>
        ))}
      </select>
    </div>
  );
}

function BsbUserIdField({
  isDrawer,
  readyRef,
  userIdDraft,
  setUserIdDraft,
  onSaveUserId,
  setNoticeState,
}: {
  isDrawer: boolean;
  readyRef: { current: boolean };
  userIdDraft: string;
  setUserIdDraft: (val: string) => void;
  onSaveUserId: (nextId: string) => void;
  setNoticeState?: (next: { text: string; error: boolean }) => void;
}): JSX.Element {
  return (
    <div class="bs-field" style={{ paddingTop: "8px" }}>
      <div class="bs-field-head">
        <label for={isDrawer ? "setting-bsbUserId" : "bsb-user-id"}>匿名贡献者 ID</label>
        <div class="bs-bsb-inline">
          <button
            id="bsb-copy-uid"
            type="button"
            class="bs-btn bs-btn-sm bs-btn-ghost"
            onClick={(e) => {
              if (!e.isTrusted || !userIdDraft) {
                return;
              }
              void navigator.clipboard?.writeText(userIdDraft).then(() => {
                setNoticeState?.({ text: "已复制空降助手用户 ID", error: false });
              });
            }}
          >
            复制
          </button>
          <button
            id="bsb-regen-uid"
            type="button"
            class="bs-btn bs-btn-sm bs-btn-ghost"
            onClick={(e) => {
              if (e.isTrusted && readyRef.current) {
                onSaveUserId(generateBsbUserId());
              }
            }}
          >
            重新生成
          </button>
        </div>
      </div>
      <input
        id={isDrawer ? "setting-bsbUserId" : "bsb-user-id"}
        type="text"
        class="bs-input"
        autocomplete="off"
        placeholder="至少 30 位匿名字符，可粘贴原有空降助手用户 ID"
        value={userIdDraft}
        onInput={(e) => setUserIdDraft(e.currentTarget.value)}
        onChange={(e) => {
          if (e.isTrusted && readyRef.current) {
            onSaveUserId(e.currentTarget.value);
          }
        }}
      />
    </div>
  );
}

export function BsbSettingsCard({
  isDrawer,
  adapter,
  settings,
  readyRef,
  onToggle,
  savePatch,
  setNoticeState,
}: BsbSettingsCardProps): JSX.Element {
  const currentUrl = settings.bsbServerUrl || DEFAULT_BSB_SERVER;
  const [servers, setServers] = useState<ServerOption[]>(() =>
    normalizeOptions(DEFAULT_BSB_SERVERS, currentUrl),
  );
  const [loadingList, setLoadingList] = useState(false);
  const [granted, setGranted] = useState<boolean | null>(null);
  const [userIdDraft, setUserIdDraft] = useState(settings.bsbUserId || "");

  useEffect(() => {
    setUserIdDraft(settings.bsbUserId || "");
  }, [settings.bsbUserId]);

  const checkPerm = useCallback(
    async (origin: string) => {
      if (!adapter.checkBsbPermission) {
        setGranted(null);
        return;
      }
      try {
        setGranted(Boolean(await adapter.checkBsbPermission(origin)));
      } catch {
        setGranted(false);
      }
    },
    [adapter],
  );

  useEffect(() => {
    void checkPerm(currentUrl);
  }, [checkPerm, currentUrl]);

  const refreshServers = useCallback(async () => {
    if (!adapter.listBsbServers) {
      return;
    }
    setLoadingList(true);
    try {
      const result = (await adapter.listBsbServers()) as {
        servers?: unknown;
        source?: string;
        granted?: boolean;
      };
      setServers(normalizeOptions(result?.servers, currentUrl));
      if (typeof result?.granted === "boolean") {
        setGranted(result.granted);
      }
      setNoticeState?.({
        text: result?.source === "remote" ? "已更新空降助手社区节点列表" : "已加载内置主节点列表",
        error: false,
      });
    } catch {
      setNoticeState?.({ text: "刷新节点列表失败，继续使用内置主节点", error: true });
    } finally {
      setLoadingList(false);
    }
  }, [adapter, currentUrl, setNoticeState]);

  const handleAuthorize = useCallback(async () => {
    if (!adapter.authorizeBsb) {
      return;
    }
    const ok = await adapter.authorizeBsb(currentUrl);
    setGranted(ok);
    setNoticeState?.({
      text: ok ? "已授权所选空降助手节点" : "尚未授予空降助手节点访问权限",
      error: !ok,
    });
  }, [adapter, currentUrl, setNoticeState]);

  const handleUserIdSave = useCallback(
    (nextId: string) => {
      const trimmed = nextId.trim();
      if (!validBsbUserId(trimmed)) {
        setNoticeState?.({ text: "用户 ID 长度需不少于 30 位且不含空格", error: true });
        return;
      }
      setUserIdDraft(trimmed);
      void savePatch("bsbUserId", async () => ({ settings: { bsbUserId: trimmed } }));
    },
    [savePatch, setNoticeState],
  );

  return (
    <div class="bs-bsb-card">
      <div class="bs-bsb-head">
        <div class="bs-row-title">空降助手社区（Re:BilibiliSponsorBlock）</div>
        <div class="bs-row-desc">优先复用社区实时标注；人工核对后可直接向社区提交新广告段</div>
      </div>

      <div class="bs-row">
        <div class="bs-row-text">
          <div class="bs-row-title">优先读取空降助手实时社区</div>
          <div class="bs-row-desc">命中社区赞助段时优先跳过，未命中时再查询本站缓存或调用 AI</div>
        </div>
        <input
          id={isDrawer ? "setting-bsbRead" : "bsb-read"}
          type="checkbox"
          role="switch"
          class="bs-switch"
          checked={settings.bsbRead !== false}
          onChange={onToggle("bsbRead")}
        />
      </div>

      <BsbNodeSelectField
        isDrawer={isDrawer}
        adapter={adapter}
        readyRef={readyRef}
        currentUrl={currentUrl}
        servers={servers}
        granted={granted}
        loadingList={loadingList}
        savePatch={savePatch}
        onCheckPerm={(origin) => void checkPerm(origin)}
        onAuthorize={() => void handleAuthorize()}
        onRefresh={() => void refreshServers()}
      />

      <BsbUserIdField
        isDrawer={isDrawer}
        readyRef={readyRef}
        userIdDraft={userIdDraft}
        setUserIdDraft={setUserIdDraft}
        onSaveUserId={handleUserIdSave}
        setNoticeState={setNoticeState}
      />
    </div>
  );
}
