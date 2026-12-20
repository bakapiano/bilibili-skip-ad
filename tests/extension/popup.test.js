import assert from "node:assert/strict";
import { test } from "node:test";
import { uiFixture } from "./ui-fixture.js";
import { deferred, flush, ref } from "./fixtures.js";

function sample() {
  return {
    video: { ...ref, route: `${ref.bvid}:p1` },
    recordToken: "record:1",
    subtitleSource: "bilibili:en",
    record: {
      video: { ...ref, title: "弹窗测试视频", duration: 100 },
      source: "shared",
      cueCount: 4,
      model: "deepseek-flash",
      elapsedMs: 200,
      segments: [{ start: 10, end: 20, brand: "测试品牌", reason: "测试广告", confidence: 0.98 }],
    },
    settings: {
      hasKey: true,
      consent: true,
      autoSkip: true,
      autoUpload: true,
      sharedUpload: true,
      sharedRead: true,
    },
    player: { ready: true, canSkip: true, canUndo: true },
    message: "1 个广告区间已就绪。",
    metrics: { apiCalls: 1, cacheHits: 2 },
    stage: "ready",
    busy: false,
  };
}
async function setup({ video = ref, handler } = {}) {
  let state = sample();
  const requests = [];
  let options = 0;
  const ui = uiFixture("popup", {
    runtime: {
      sendMessage: async (message) => {
        assert.equal(message.type, "GET_ACTIVE");
        return { ok: true, data: { video, tabId: 7, settings: state.settings } };
      },
      openOptionsPage: async () => {
        options++;
      },
    },
    tabs: {
      sendMessage: async (tabId, message) => {
        assert.equal(tabId, 7);
        requests.push(message);
        if (handler) {
          const response = await handler(message);
          if (response) {
            return response;
          }
        }
        return { ok: true, data: state };
      },
    },
  });
  await flush();
  return {
    ...ui,
    requests,
    setState: (value) => {
      state = value;
    },
    options: () => options,
  };
}

test("native popup renders markers, language, metrics and all playback/cache actions", async () => {
  const f = await setup();
  assert.equal(f.get("source").textContent, "线上缓存");
  assert.equal(f.get("video-title").textContent, "弹窗测试视频");
  assert.match(f.get("meta").textContent, /字幕：英文（4 句）/);
  assert.match(f.get("meta").textContent, /模型请求 1 次/);
  assert.equal(f.get("meter").children[0].style.left, "10%");
  assert.equal(f.get("meter-flags").children[0].textContent, "1");
  assert.match(f.get("upload-status").textContent, /自动上传共享：已开启/);
  const segment = f.get("segments").children[0];
  assert.equal(segment.children[0].className, "segment-head");
  assert.equal(segment.children[0].children[0].textContent, "1");
  assert.equal(segment.children[0].children[2].textContent, "00:10–00:20");
  assert.equal(segment.children[2].children[0].textContent, "试听");
  assert.equal(segment.children[2].children[0]["aria-label"], "试听第 1 段广告边界");
  assert.equal(segment.children[2].children[1].textContent, "跳至结束");
  assert.equal(segment.children[2].children[1]["aria-label"], "跳至第 1 段结束");
  assert.equal(segment.children[2].children[3].textContent, "不是广告");
  for (const action of ["analyze", "refresh", "online", "toggle", "skip", "undo", "upload"]) {
    await f.get(action).emit("click");
    await flush();
    assert.equal(f.requests.at(-1).action, action);
    assert.equal(f.requests.at(-1).route, `${ref.bvid}:p1`);
    assert.equal(f.requests.at(-1).recordToken, "record:1");
  }
  for (const button of f.all().filter((el) => el.dataset.segmentAction)) {
    await button.emit("click");
    await flush();
    assert.equal(f.requests.at(-1).action, button.dataset.segmentAction);
    assert.equal(f.requests.at(-1).index, 0);
  }
  await f.get("options").emit("click");
  assert.equal(f.options(), 1);
});

test("UI fixture textContent reads descendants and clears children on assignment", async (t) => {
  const fixture = await setup();
  t.after(() => fixture.close());
  const create = fixture.sandbox.document.createElement;
  const parent = create("div");
  const child = create("strong");
  child.textContent = "思考复核确认";
  parent.append(child);
  assert.equal(parent.textContent, "思考复核确认");
  parent.textContent = "替换内容";
  assert.equal(parent.children.length, 0);
  assert.equal(parent.textContent, "替换内容");
  parent.replaceChildren(child);
  assert.equal(parent.textContent, "思考复核确认");
});

test("local two-tier popup renders confirmation without a score and suppresses sharing", async () => {
  const f = await setup();
  const state = sample();
  state.recordToken = "local-two-tier";
  state.record.decisionMode = "two-tier";
  state.record.localOnly = true;
  delete state.record.segments[0].confidence;
  state.record.segments[0].decisionSource = "thinking-review";
  Object.assign(state.settings, {
    localOnly: true,
    sharedRead: false,
    sharedUpload: false,
    autoUpload: false,
  });
  f.setState(state);
  await f.poll();
  assert.match(f.get("segments").children[0].children[0].textContent, /已复核/);
  assert.equal(f.get("upload").hidden, true);
  assert.equal(f.get("online").disabled, true);
  assert.match(f.get("upload-status").textContent, /结果仅保存在本机/);
  assert.match(f.get("meta").textContent, /字幕：英文/);
  f.close();
});

test("keyless popup offers cache lookup and keeps shared-marker playback actions available", async () => {
  const f = await setup();
  const state = sample();
  state.settings.hasKey = false;
  state.settings.consent = false;
  f.setState(state);
  await f.poll();
  assert.equal(f.get("analyze").textContent, "查询共享缓存");
  assert.equal(f.get("skip").disabled, false);
  assert.equal(f.get("toggle").disabled, false);
  assert.match(f.get("meta").textContent, /复用已有缓存/);
  await f.get("analyze").emit("click");
  await flush();
  assert.equal(f.requests.at(-1).action, "analyze");
  assert.equal(f.options(), 0);
  state.record = null;
  state.recordToken = "";
  state.asrRequired = true;
  f.setState(state);
  await f.poll();
  assert.equal(f.get("analyze").textContent, "转写并查询共享缓存");
  assert.equal(f.get("source").textContent, "缓存模式");
  state.settings.sharedRead = false;
  f.setState(state);
  await f.poll();
  assert.equal(f.get("analyze").textContent, "读取本地缓存");
});

test("popup honors busy/read/upload switches and clears markers when the page changes", async () => {
  const f = await setup();
  const busy = sample();
  busy.busy = true;
  busy.settings.sharedUpload = false;
  busy.settings.sharedRead = false;
  f.setState(busy);
  await f.poll();
  assert.equal(f.get("online").disabled, true);
  assert.equal(f.get("analyze").disabled, true);
  assert.equal(f.get("upload").hidden, true);
  assert.ok(
    f
      .all()
      .filter((el) => el.dataset.segmentAction)
      .every((el) => el.disabled),
  );
  f.setState({ ...sample(), video: null, record: null, recordToken: "", player: {} });
  await f.poll();
  assert.equal(f.get("meter").children.length, 0);
  assert.equal(f.get("analyze").disabled, true);
});

test("popup polling is read-only, stops on close and untrusted clicks stay inert", async () => {
  const f = await setup();
  await f.get("analyze").emit("click", false);
  await f.get("options").emit("click", false);
  await f.poll();
  assert.ok(f.requests.every((message) => message.action === "state"));
  assert.equal(f.options(), 0);
  f.close();
  const count = f.requests.length;
  await f.poll();
  assert.equal(f.requests.length, count);
});

test("popup explains unavailable or outdated page controllers and ordinary tabs", async () => {
  const f = await setup({
    handler: async () => {
      throw new Error("synthetic disconnected");
    },
  });
  assert.match(f.get("status").textContent, /未连接到视频页/);
  assert.equal(f.get("analyze").disabled, true);
  const g = await setup({ video: null });
  assert.equal(g.requests.length, 0);
  assert.equal(g.get("analyze").disabled, true);
});

test("a stale poll response cannot replace the state returned by a newer command", async () => {
  const gate = deferred();
  let reads = 0;
  const f = await setup({
    handler: async (message) => {
      if (message.action === "state" && ++reads === 2) {
        return gate.promise;
      }
      if (message.action === "toggle") {
        const state = sample();
        state.settings.autoSkip = false;
        return { ok: true, data: state };
      }
    },
  });
  const poll = f.poll();
  await f.get("toggle").emit("click");
  await flush();
  gate.resolve({ ok: true, data: sample() });
  await poll;
  assert.equal(f.get("toggle").textContent, "自动跳过");
  assert.equal(f.get("toggle")["aria-checked"], "false");
});

test("popup requests gateway host permission inline and retries analysis when granted", async () => {
  const permissionRequests = [];
  const state = sample();
  state.record = null;
  state.recordToken = "";
  state.stage = "error";
  state.errorCode = "GATEWAY_PERMISSION";
  state.message = "需要授权本机网关";
  state.settings.modelProvider = "compatible";
  state.settings.gatewayUrl = "http://127.0.0.1:7863/v1";
  const requests = [];
  const f = uiFixture("popup", {
    permissions: {
      request: async (req) => {
        permissionRequests.push(req);
        return true;
      },
    },
    runtime: {
      sendMessage: async () => ({
        ok: true,
        data: { video: ref, tabId: 7, settings: state.settings },
      }),
      openOptionsPage: async () => {},
    },
    tabs: {
      sendMessage: async (_tabId, message) => {
        requests.push(message);
        return { ok: true, data: state };
      },
    },
  });
  await flush();
  const authBtn = f.get("error-actions").children[0];
  assert.equal(authBtn.textContent, "一键授权本机网关");
  await authBtn.emit("click");
  await flush();
  assert.deepEqual(structuredClone(permissionRequests), [{ origins: ["http://127.0.0.1/*"] }]);
  assert.equal(requests.at(-1).action, "analyze");
  f.close();
});

test("popup offers cancel action while analyzing so slow gateway calls never trap the UI", async () => {
  const f = await setup();
  const state = sample();
  state.busy = true;
  state.analyzing = true;
  f.setState(state);
  await f.poll();
  assert.equal(f.get("analyze").disabled, false);
  assert.equal(f.get("analyze").textContent, "停止识别");
  assert.equal(f.get("refresh").disabled, true);
  await f.get("analyze").emit("click");
  await flush();
  assert.equal(f.requests.at(-1).action, "cancel");
  f.close();
});

test("popup authorizes asrApiUrl inline on GATEWAY_PERMISSION when model gatewayUrl is empty or both are set", async () => {
  // 1. Only ASR API URL configured (gatewayUrl empty)
  const asrOnlyRequests = [];
  const asrOnlyState = sample();
  asrOnlyState.record = null;
  asrOnlyState.recordToken = "";
  asrOnlyState.stage = "error";
  asrOnlyState.errorCode = "GATEWAY_PERMISSION";
  asrOnlyState.message = "需要授权浏览器访问语音转写接口地址";
  asrOnlyState.settings.gatewayUrl = "";
  asrOnlyState.settings.asrEnabled = true;
  asrOnlyState.settings.asrProvider = "api";
  asrOnlyState.settings.asrApiUrl = "http://127.0.0.1:8001/v1";
  const actions1 = [];
  const f1 = uiFixture("popup", {
    permissions: {
      request: async (req) => {
        asrOnlyRequests.push(req);
        return true;
      },
    },
    runtime: {
      sendMessage: async () => ({
        ok: true,
        data: { video: ref, tabId: 7, settings: asrOnlyState.settings },
      }),
      openOptionsPage: async () => {},
    },
    tabs: {
      sendMessage: async (_tabId, message) => {
        actions1.push(message);
        return { ok: true, data: asrOnlyState };
      },
    },
  });
  await flush();
  const btn1 = f1.get("error-actions").children[0];
  assert.equal(btn1.textContent, "一键授权转写接口");
  await btn1.emit("click");
  await flush();
  assert.deepEqual(structuredClone(asrOnlyRequests), [{ origins: ["http://127.0.0.1/*"] }]);
  assert.equal(actions1.at(-1).action, "analyze");
  f1.close();

  // 2. Both gatewayUrl and asrApiUrl configured on distinct hosts -> single combined origins request
  const bothRequests = [];
  const bothState = sample();
  bothState.record = null;
  bothState.recordToken = "";
  bothState.stage = "error";
  bothState.errorCode = "GATEWAY_PERMISSION";
  bothState.message = "需要授权浏览器访问语音转写接口地址";
  bothState.settings.modelProvider = "compatible";
  bothState.settings.gatewayUrl = "http://127.0.0.1:4141/v1";
  bothState.settings.asrEnabled = true;
  bothState.settings.asrProvider = "api";
  bothState.settings.asrApiUrl = "http://192.168.1.50:8001/v1";
  const actions2 = [];
  const f2 = uiFixture("popup", {
    permissions: {
      request: async (req) => {
        bothRequests.push(req);
        return true;
      },
    },
    runtime: {
      sendMessage: async () => ({
        ok: true,
        data: { video: ref, tabId: 7, settings: bothState.settings },
      }),
      openOptionsPage: async () => {},
    },
    tabs: {
      sendMessage: async (_tabId, message) => {
        actions2.push(message);
        return { ok: true, data: bothState };
      },
    },
  });
  await flush();
  const btn2 = f2.get("error-actions").children[0];
  await btn2.emit("click");
  await flush();
  assert.deepEqual(structuredClone(bothRequests), [
    { origins: ["http://192.168.1.50/*", "http://127.0.0.1/*"] },
  ]);
  assert.equal(actions2.at(-1).action, "analyze");
  f2.close();
});

test("rapid -2s fine-tune clicks coalesce in-flight saves, clamp cleanly and never shift status bar", async (t) => {
  const firstGate = deferred();
  const editCalls = [];
  const state = sample();
  state.record.key = "rec-rapid";
  state.recordToken = "rec-rapid:1";
  state.record.segments = [
    { start: 10, end: 20, brand: "测试品牌", reason: "测试广告", confidence: 0.98 },
  ];
  let version = 1;
  const f = await setup({
    handler: async (message) => {
      if (message.action === "edit") {
        editCalls.push({ start: message.start, end: message.end, token: message.recordToken });
        const callIndex = editCalls.length;
        const reply = structuredClone(state);
        reply.record.segments[0].start = message.start;
        reply.record.segments[0].end = message.end;
        reply.record.segments[0].edited = true;
        version += 10;
        reply.record.updatedAt = version;
        reply.recordToken = `rec-rapid:${version}`;
        if (callIndex === 1) {
          await firstGate.promise;
        }
        return { ok: true, data: reply };
      }
      return { ok: true, data: state };
    },
  });
  t.after(() => f.close());

  // Open fine-tune editor on segment #1
  const editToggle = f.all().find((el) => el["aria-label"] === "微调第 1 段起止边界");
  assert.ok(editToggle);
  await editToggle.emit("click");
  assert.equal(f.get("status-bar").hidden, true);
  assert.equal(f.get("playback-bar").hidden, true, "playback bar stays hidden while fine-tuning");
  assert.equal(f.get("problem-layer").hidden, true);
  assert.equal(f.get("problem").textContent, "");

  // Click -2s seven times rapidly while the first async save is still in flight (10 -> 8 -> 6 -> 4 -> 2 -> 0 -> 0)
  for (let i = 0; i < 7; i++) {
    const minus2 = f.all().find((el) => el.dataset.editBoundary === "start:-2");
    assert.ok(minus2, `start:-2 button remains mounted on rapid click #${i + 1}`);
    assert.equal(minus2.disabled, false, "rapid edit never disables fine-tune controls");
    await minus2.emit("click");
  }
  // Optimistic UI already clamped cleanly at 00:00.0 with zero errors and only 1 IPC started so far
  assert.equal(f.all().find((el) => el.dataset.editInput === "start").value, "00:00.0");
  assert.equal(f.get("problem-layer").hidden, true);
  assert.equal(f.get("problem").textContent, "");
  assert.equal(f.get("status-bar").hidden, true);
  assert.equal(editCalls.length, 1);
  assert.equal(editCalls[0].start, 8);

  // Resolve the first (stale) IPC; coalesced second IPC should persist final start=0 without reverting to 8
  firstGate.resolve();
  await flush();
  await flush();
  assert.equal(editCalls.length, 2);
  assert.equal(editCalls[1].start, 0);
  assert.equal(editCalls[1].end, 20);
  assert.equal(f.all().find((el) => el.dataset.editInput === "start").value, "00:00.0");
  assert.equal(f.get("problem").textContent, "");
  assert.equal(f.get("status-bar").hidden, true);
});

test("transient validation errors show in floating #problem toast without unhiding #status-bar", async (t) => {
  const f = await setup();
  t.after(() => f.close());

  const editToggle = f.all().find((el) => el["aria-label"] === "微调第 1 段起止边界");
  await editToggle.emit("click");
  assert.equal(f.get("status-bar").hidden, true);
  assert.equal(f.get("problem-layer").hidden, true);

  const startInput = f.all().find((el) => el.dataset.editInput === "start");
  startInput.value = "not-a-time";
  await startInput.emit("blur");

  assert.equal(f.get("status-bar").hidden, true, "inline status-bar must stay hidden (0px shift)");
  assert.equal(f.get("problem-layer").hidden, false);
  assert.equal(f.get("problem").hidden, false);
  assert.match(f.get("problem").textContent, /时间格式无效/);

  await f.get("problem-close").emit("click");
  assert.equal(f.get("problem-layer").hidden, true);
  assert.equal(f.get("problem").hidden, true);
  assert.equal(f.get("problem").textContent, "");
});

test("explicit edit mode pill toggles with fine-tune/preview and exits cleanly via #exit-edit-mode", async () => {
  let state = sample();
  const f = await setup({
    handler: async (message) => {
      if (message.action === "preview") {
        state = { ...state, editingActive: true, editingMode: true };
        return { ok: true, data: state };
      }
      if (message.action === "SET_EDITING_STATE") {
        state = {
          ...state,
          editingActive: Boolean(message.active),
          editingMode: Boolean(message.active),
        };
        return { ok: true, data: state };
      }
      if (message.action === "markCancel") {
        state = {
          ...state,
          pendingMarkStart: null,
          player: { ...state.player, pendingMarkStart: null },
        };
        return { ok: true, data: state };
      }
      return { ok: true, data: state };
    },
  });

  // Initially not in edit mode: auto-skip switch visible, edit-mode pill hidden
  assert.equal(f.get("auto-skip-wrap").hidden, false);
  assert.equal(f.get("edit-mode-pill").hidden, true);

  // Opening 微调 enters edit mode and swaps header pill cleanly
  const editToggle = f.all().find((el) => el["aria-label"] === "微调第 1 段起止边界");
  await editToggle.emit("click");
  await flush();
  assert.equal(f.requests.at(-1).action, "SET_EDITING_STATE");
  assert.equal(f.requests.at(-1).active, true);
  assert.equal(f.get("edit-mode-pill").hidden, false);
  assert.equal(f.get("auto-skip-wrap").hidden, true);

  await f.poll();
  assert.equal(f.requests.at(-1).action, "state");
  assert.equal(f.requests.at(-1).editing, true);

  // Clicking #exit-edit-mode collapses 微调, restores #auto-skip-wrap, and sends active:false
  await f.get("exit-edit-mode").emit("click");
  await flush();
  assert.equal(f.requests.at(-1).action, "SET_EDITING_STATE");
  assert.equal(f.requests.at(-1).active, false);
  assert.equal(f.get("edit-mode-pill").hidden, true);
  assert.equal(f.get("auto-skip-wrap").hidden, false);
  assert.equal(
    f.all().find((el) => el.dataset.editInput === "start"),
    undefined,
  );

  // Clicking 试听 (with 微调 closed) enters edit mode, shows pill, and keeps heartbeat editing:true on poll
  const previewBtn = f.all().find((el) => el.dataset.segmentAction === "preview");
  await previewBtn.emit("click");
  await flush();
  assert.equal(f.get("edit-mode-pill").hidden, false);
  assert.equal(f.get("auto-skip-wrap").hidden, true);
  await f.poll();
  assert.equal(f.requests.at(-1).action, "state");
  assert.equal(f.requests.at(-1).editing, true);

  // Closing popup while in preview edit mode sends active:false
  f.close();
  await flush();
  assert.equal(f.requests.at(-1).action, "SET_EDITING_STATE");
  assert.equal(f.requests.at(-1).active, false);
});

test("popup collapses fine-tune and stays exited when player pill exits edit mode externally", async (t) => {
  let state = { ...sample(), editingActive: false, editingMode: false, editingExitSeq: 0 };
  const f = await setup({
    handler: async (message) => {
      if (message.action === "SET_EDITING_STATE") {
        state = {
          ...state,
          editingActive: Boolean(message.active),
          editingMode: Boolean(message.active),
        };
        return { ok: true, data: state };
      }
      return { ok: true, data: state };
    },
  });
  t.after(() => f.close());

  // Open 微调 -> enters edit mode
  const editToggle = f.all().find((el) => el["aria-label"] === "微调第 1 段起止边界");
  await editToggle.emit("click");
  await flush();
  assert.ok(f.all().find((el) => el.dataset.editInput === "start"));
  assert.equal(f.get("edit-mode-pill").hidden, false);
  assert.equal(f.get("auto-skip-wrap").hidden, true);

  // Simulate user clicking 退出 directly on the player bottom-left pill (controller bumps editingExitSeq -> 1)
  state = { ...state, editingActive: false, editingMode: false, editingExitSeq: 1 };
  await f.poll();
  assert.equal(
    f.all().find((el) => el.dataset.editInput === "start"),
    undefined,
  );
  assert.equal(f.get("edit-mode-pill").hidden, true);
  assert.equal(f.get("auto-skip-wrap").hidden, false);

  // Subsequent poll must send editing:false with updated editingExitSeq:1 (never re-enabling edit mode)
  await f.poll();
  assert.equal(f.requests.at(-1).action, "state");
  assert.equal(f.requests.at(-1).editing, false);
  assert.equal(f.requests.at(-1).editingExitSeq, 1);
});

test("popup keeps status-bar visible when awaitMedia is true even after a record is populated", async (t) => {
  const f = await setup({
    handler: () => ({
      ok: true,
      data: {
        ...sample(),
        awaitMedia: true,
        message: "视频正在加载，请稍候…",
      },
    }),
  });
  t.after(() => f.close());

  assert.equal(f.get("status-bar").hidden, false);
  assert.equal(f.get("status").textContent, "视频正在加载，请稍候…");
});

test("popup shows the prefetch progress line while the list is parsed", async () => {
  const state = {
    video: { ...ref, route: `${ref.bvid}:p1` },
    settings: { hasKey: true, consent: true },
    prefetch: { status: "waiting", total: 0 },
    player: { ready: true },
    stage: "ready",
    busy: false,
  };
  const ui = uiFixture("popup", {
    runtime: {
      sendMessage: async () => ({ ok: true, data: { video: ref, tabId: 7, settings: {} } }),
      openOptionsPage: async () => {},
    },
    tabs: { sendMessage: async () => ({ ok: true, data: state }) },
  });
  await flush();
  assert.equal(ui.get("prefetch-bar").hidden, false);
  assert.match(ui.get("prefetch-summary").textContent, /等待列表/);
});

test("popup shows prefetch progress from its initial active-page snapshot", async (t) => {
  const initialPrefetch = {
    status: "running",
    total: 4,
    done: 1,
    transcribed: 1,
    identified: 1,
    waitingTranscribe: 2,
    waitingAnalyze: 1,
  };
  const pendingPoll = deferred();
  const ui = uiFixture("popup", {
    runtime: {
      sendMessage: async () => ({
        ok: true,
        data: { video: ref, tabId: 7, settings: {}, prefetch: initialPrefetch },
      }),
      openOptionsPage: async () => {},
    },
    tabs: { sendMessage: async () => pendingPoll.promise },
  });
  t.after(() => ui.close());
  await flush();

  assert.equal(ui.get("prefetch-bar").hidden, false);
  assert.match(ui.get("prefetch-summary").textContent, /预读中 1\/4/);
  assert.match(ui.get("prefetch-summary").textContent, /已转写 1/);

  pendingPoll.resolve({ ok: true, data: { ...sample(), prefetch: initialPrefetch } });
  await flush();
  assert.match(ui.get("prefetch-summary").textContent, /待识别 1/);
});
