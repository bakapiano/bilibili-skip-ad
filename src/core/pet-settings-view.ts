import {
  DEFAULT_PET_SETTINGS,
  PET_DIALOGUES,
  PET_TEXT_LIMITS,
  validatePetSettings,
  petDialogueGroups,
} from "./pet-config.js";
import { readPetAudio } from "./pet-audio.js";
import { bindPetCropControls } from "./pet-settings-crop.js";

interface PetAssetsLike {
  image: string;
  soundName: string;
  enabled: boolean;
}

interface PetSettingsOptions {
  save: (patch: Record<string, unknown>) => Promise<unknown>;
  assets?: PetAssetsLike;
}

const PET_SETTINGS_HTML = `
    <div class="pet-preferences">
      <p class="pet-hint">设置保存在本机，修改后自动同步到已打开的视频页。</p>
      <label class="pet-switch"><input id="pet-enabled" type="checkbox" role="switch" /><span>显示宠物</span></label>
      <label class="pet-switch"><input id="pet-mirror" type="checkbox" role="switch" /><span>左右翻转，默认放到左下角</span></label>
      <label class="pet-switch"><input id="pet-sound" type="checkbox" role="switch" /><span>点击音效</span></label>
      <p id="pet-sound-name" class="pet-hint"></p>
      <label class="pet-volume" for="pet-volume">音量 <input id="pet-volume" type="range" min="0" max="100" step="1" /><output id="pet-volume-label"></output></label>
      <div class="pet-audio-upload">
        <label class="pet-upload" for="pet-audio-file">上传点击音频<input class="sr-only" id="pet-audio-file" type="file" accept="audio/mpeg,audio/wav,audio/ogg,audio/mp4,.mp3,.wav,.ogg,.m4a" /></label>
        <button id="pet-audio-reset" type="button">恢复默认音效</button>
        <p class="pet-hint">MP3、WAV、OGG、M4A，最大 1 MiB、10 秒。音频仅保存在本机，上传后点击宠物试听。</p>
      </div>
      <div class="pet-appearance">
        <div class="pet-image-frame"><img id="pet-image-preview" alt="当前宠物图片" /></div>
        <div><h3>角色图片</h3><p class="pet-hint">PNG、JPEG、WebP，原图最大 10 MiB。拖动与缩放后保存为透明 PNG，图片仅在本机处理。</p>
          <label class="pet-upload" for="pet-image-file">上传并裁剪图片<input class="sr-only" id="pet-image-file" type="file" accept="image/png,image/jpeg,image/webp" /></label>
          <button id="pet-image-reset" type="button">恢复默认图片</button>
        </div>
      </div>
      <div id="pet-crop-dialog" class="pet-crop" role="dialog" aria-label="裁剪宠物图片" hidden>
        <h3>拖动图片调整位置</h3><canvas id="pet-crop-canvas" width="256" height="256" aria-label="裁剪预览，使用下方滑块也可调整位置"></canvas>
        <label for="pet-crop-zoom">缩放 <input id="pet-crop-zoom" type="range" min="1" max="4" step="0.01" value="1" /></label>
        <label for="pet-crop-x">水平位置 <input id="pet-crop-x" type="range" min="-384" max="384" step="1" value="0" /></label>
        <label for="pet-crop-y">垂直位置 <input id="pet-crop-y" type="range" min="-384" max="384" step="1" value="0" /></label>
        <div class="pet-actions"><button id="pet-crop-save" type="button">使用这张图片</button><button id="pet-crop-fit" type="button">完整显示</button><button id="pet-crop-cancel" type="button">取消</button></div>
      </div>
      <div class="pet-dialogue-editor">
        <h3>气泡台词</h3><label for="pet-scene">触发场景</label><select id="pet-scene"></select>
        <p id="pet-tokens" class="pet-hint"></p>
        <label for="pet-title">标题台词（最多 160 字，可换行）</label><textarea id="pet-title" rows="3" maxlength="160"></textarea>
        <div class="pet-dialogue-preview" aria-label="文案示例预览"><strong id="pet-preview-title"></strong></div>
        <div class="pet-actions"><button id="pet-reset-scene" type="button">恢复本场景</button><button id="pet-reset-dialogues" type="button">恢复全部台词</button></div>
        <label for="pet-panel-label">面板按钮文字</label><input id="pet-panel-label" type="text" maxlength="12" />
      </div>
      <div class="pet-save-state"><span id="pet-save-status" role="status">正在读取宠物设置…</span><button id="pet-retry-save" type="button" hidden>重试保存</button></div>
    </div>`;

interface PetViewState {
  current: Record<string, unknown>;
  ready: boolean;
  sceneGroups: ReturnType<typeof petDialogueGroups>;
  pending: number;
  revision: number;
  tail: Promise<unknown>;
  failedFields: Map<string, unknown>;
  fieldRevisions: Map<string, number>;
  audioUpload: AbortController | undefined;
}

function bindDialogueAndAudioControls(ctx: {
  state: PetViewState;
  view: Window & typeof globalThis;
  lifetime: AbortController;
  get: <T extends HTMLElement>(id: string) => T;
  on: (id: string, type: string, fn: (event: Event) => unknown) => void;
  status: (text: string, error?: boolean) => void;
  persist: (patch: Record<string, unknown>) => Promise<void>;
  preview: () => void;
  showScene: () => void;
  refreshSceneGroups: () => void;
}) {
  const {
    state,
    view,
    lifetime,
    get,
    on,
    status,
    persist,
    preview,
    showScene,
    refreshSceneGroups,
  } = ctx;
  for (const [id, field] of [
    ["pet-enabled", "petEnabled"],
    ["pet-mirror", "petMirror"],
    ["pet-sound", "petSound"],
  ]) {
    on(id, "change", () => persist({ [field]: get<HTMLInputElement>(id).checked }));
  }
  on("pet-volume", "input", () => {
    get("pet-volume-label").textContent = `${get<HTMLInputElement>("pet-volume").value}%`;
  });
  on("pet-volume", "change", () =>
    persist({ petVolume: Number(get<HTMLInputElement>("pet-volume").value) }),
  );
  on("pet-audio-file", "change", async () => {
    const file = get<HTMLInputElement>("pet-audio-file").files?.[0];
    if (!file) {
      return;
    }
    state.audioUpload?.abort();
    const upload = new view.AbortController();
    state.audioUpload = upload;
    status("正在读取本机音频…");
    try {
      const patch = await readPetAudio(file, view, upload.signal);
      if (state.audioUpload === upload && !lifetime.signal.aborted) {
        await persist(patch);
      }
    } catch (error) {
      if (!upload.signal.aborted) {
        throw error;
      }
    } finally {
      if (state.audioUpload === upload) {
        state.audioUpload = undefined;
        get<HTMLInputElement>("pet-audio-file").value = "";
      }
    }
  });
  on("pet-audio-reset", "click", () => {
    state.audioUpload?.abort();
    state.audioUpload = undefined;
    get<HTMLInputElement>("pet-audio-file").value = "";
    return persist({ petAudio: "", petAudioName: "" });
  });
  on("pet-panel-label", "change", () =>
    persist({ petPanelLabel: get<HTMLInputElement>("pet-panel-label").value }),
  );
  on("pet-scene", "change", showScene);
  for (const field of Object.keys(PET_TEXT_LIMITS)) {
    on(`pet-${field}`, "input", preview);
    on(`pet-${field}`, "change", () => {
      const scene = get<HTMLSelectElement>("pet-scene").value;
      const group = state.sceneGroups.find((item) => item.id === scene)!;
      const text = get<HTMLTextAreaElement>(`pet-${field}`).value;
      return persist({
        petDialogues: {
          ...(state.current.petDialogues as Record<string, unknown>),
          ...Object.fromEntries(group.scenes.map((member) => [member, { [field]: text }])),
        },
      }).then(() => {
        if (lifetime.signal.aborted) {
          return;
        }
        const unchanged = get<HTMLTextAreaElement>("pet-title").value === text;
        refreshSceneGroups();
        if (unchanged) {
          showScene();
        }
      });
    });
  }
  on("pet-reset-scene", "click", async () => {
    const dialogues = { ...(state.current.petDialogues as Record<string, unknown>) };
    const selectedScene = get<HTMLSelectElement>("pet-scene").value;
    for (const scene of state.sceneGroups.find((group) => group.id === selectedScene)!.scenes) {
      delete dialogues[scene];
    }
    await persist({ petDialogues: dialogues });
    refreshSceneGroups();
    showScene();
  });
  on("pet-reset-dialogues", "click", async () => {
    if (view.confirm("恢复全部气泡台词为默认内容？")) {
      await persist({ petDialogues: {} });
      refreshSceneGroups();
      showScene();
    }
  });
  on("pet-image-reset", "click", () => persist({ petImage: "" }));
  on(
    "pet-retry-save",
    "click",
    () => state.failedFields.size && persist(Object.fromEntries(state.failedFields)),
  );
}

function createPetViewHelpers(
  state: PetViewState,
  doc: Document,
  get: <T extends HTMLElement>(id: string) => T,
  assets: PetAssetsLike | undefined,
) {
  const preview = () => {
    const tokens: Record<string, string> = { seconds: "35.7", cost: "0.00075476" };
    get("pet-preview-title").textContent = get<HTMLTextAreaElement>("pet-title").value.replace(
      /\{(seconds|cost)\}/g,
      (_, token: string) => tokens[token],
    );
  };
  const showScene = () => {
    const scene = get<HTMLSelectElement>("pet-scene").value;
    const defaults = PET_DIALOGUES[scene];
    const custom = (state.current.petDialogues as Record<string, { title?: string }>)[scene] || {};
    get<HTMLTextAreaElement>("pet-title").value = custom.title ?? defaults.title;
    get("pet-tokens").textContent = defaults.tokens?.length
      ? `可用占位符：${defaults.tokens.map((token) => `{${token}}`).join("、")}，会自动替换为本次实际数值。`
      : "这个场景可直接填写你喜欢的文字。";
    preview();
  };
  const refreshSceneGroups = () => {
    const select = get<HTMLSelectElement>("pet-scene");
    const previous = select.value;
    state.sceneGroups = petDialogueGroups(
      state.current as { petDialogues?: Record<string, { title?: string }> },
    );
    select.replaceChildren();
    for (const group of state.sceneGroups) {
      const option = doc.createElement("option");
      option.value = group.id;
      option.textContent = group.label;
      select.append(option);
    }
    select.value =
      state.sceneGroups.find((group) => group.scenes.includes(previous))?.id ||
      state.sceneGroups[0].id;
  };
  const showAppearance = () => {
    const previewImg = get<HTMLImageElement>("pet-image-preview");
    previewImg.src = (state.current.petImage as string) || assets!.image;
    previewImg.style.transform = state.current.petMirror ? "scaleX(-1)" : "none";
    get("pet-volume-label").textContent = `${state.current.petVolume}%`;
    const soundName = state.current.petAudio
      ? (state.current.petAudioName as string) || "自定义音频"
      : assets!.soundName;
    get("pet-sound-name").textContent =
      `当前音效：${soundName}。完成单击后播放，拖动用于调整位置。`;
  };
  return { preview, showScene, refreshSceneGroups, showAppearance };
}

function createPetPersist(
  state: PetViewState,
  lifetime: AbortController,
  save: (patch: Record<string, unknown>) => Promise<unknown>,
  showAppearance: () => void,
  status: (text: string, error?: boolean) => void,
) {
  return async function persist(patch: Record<string, unknown>) {
    if (!state.ready) {
      return;
    }
    state.current = { ...state.current, ...validatePetSettings({ ...state.current, ...patch }) };
    const attempt = ++state.revision;
    state.pending++;
    for (const field of Object.keys(patch)) {
      state.fieldRevisions.set(field, attempt);
      state.failedFields.delete(field);
    }
    showAppearance();
    status("正在保存…");
    const task = state.tail.then(() => (lifetime.signal.aborted ? undefined : save(patch)));
    state.tail = task.catch(() => {});
    try {
      await task;
      if (attempt === state.revision) {
        status("已自动保存");
      }
    } catch (error) {
      for (const [field, value] of Object.entries(patch)) {
        if (state.fieldRevisions.get(field) === attempt) {
          state.failedFields.set(field, value);
        }
      }
      status((error as { message?: string }).message || "保存未完成，请重试。", true);
      throw error;
    } finally {
      state.pending--;
      if (state.failedFields.size) {
        status("部分宠物设置待保存，请重试。", true);
      }
    }
  };
}

export function bindPetSettings(
  container: HTMLElement,
  {
    save,
    assets = (globalThis as { BiliSkipPetAssets?: PetAssetsLike }).BiliSkipPetAssets,
  }: PetSettingsOptions = { save: async () => {} },
) {
  const doc = container.ownerDocument;
  const view = doc.defaultView!;
  const lifetime = new view.AbortController();
  container.innerHTML = PET_SETTINGS_HTML;
  const get = <T extends HTMLElement>(id: string) => container.querySelector(`#${id}`) as T;
  const state: PetViewState = {
    current: { ...DEFAULT_PET_SETTINGS },
    ready: false,
    sceneGroups: [],
    pending: 0,
    revision: 0,
    tail: Promise.resolve(),
    failedFields: new Map(),
    fieldRevisions: new Map(),
    audioUpload: undefined,
  };
  const status = (text: string, error = false) => {
    if (!lifetime.signal.aborted) {
      get("pet-save-status").textContent = text;
      get("pet-save-status").classList.toggle("error", error);
      get("pet-retry-save").hidden = !state.failedFields.size;
    }
  };
  const on = (id: string, type: string, fn: (event: Event) => unknown) =>
    get(id).addEventListener(
      type,
      (event) => {
        if (!event.isTrusted || lifetime.signal.aborted) {
          return;
        }
        if (type === "click") {
          event.preventDefault();
        }
        try {
          return Promise.resolve(fn(event)).catch((error: { message?: string }) =>
            status(error.message || "操作失败", true),
          );
        } catch (error) {
          status((error as { message?: string }).message || "操作失败", true);
        }
      },
      { signal: lifetime.signal },
    );
  const { preview, showScene, refreshSceneGroups, showAppearance } = createPetViewHelpers(
    state,
    doc,
    get,
    assets,
  );
  const persist = createPetPersist(state, lifetime, save, showAppearance, status);
  const { closeCrop } = bindPetCropControls({ doc, view, lifetime, get, on, persist });
  bindDialogueAndAudioControls({
    state,
    view,
    lifetime,
    get,
    on,
    status,
    persist,
    preview,
    showScene,
    refreshSceneGroups,
  });
  return {
    load(settings: Record<string, unknown>) {
      if (state.pending || state.failedFields.size || lifetime.signal.aborted) {
        return;
      }
      state.current = validatePetSettings(settings);
      get<HTMLInputElement>("pet-enabled").checked = Boolean(
        state.current.petEnabled ?? assets!.enabled,
      );
      get<HTMLInputElement>("pet-mirror").checked = Boolean(state.current.petMirror);
      get<HTMLInputElement>("pet-sound").checked = Boolean(state.current.petSound);
      get<HTMLInputElement>("pet-volume").value = String(state.current.petVolume);
      get<HTMLInputElement>("pet-panel-label").value = String(state.current.petPanelLabel);
      refreshSceneGroups();
      showScene();
      showAppearance();
      state.ready = true;
      status("修改后自动保存");
    },
    destroy() {
      state.audioUpload?.abort();
      closeCrop();
      lifetime.abort();
    },
  };
}
