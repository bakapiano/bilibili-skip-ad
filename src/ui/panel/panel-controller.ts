import { errorMessage } from "./panel-dom";
import { pendingMarkStart } from "./panel-format";
import { renderPanel } from "./panel-render";
import { renderRecords } from "./panel-records";
import type {
  ActiveInfo,
  EditableControl,
  IndexedEl,
  PanelMountAdapter,
  PanelSettings,
  PanelSnap,
  PlayerCoreApi,
  QueuedEdit,
} from "./panel-types";

const DISCONNECTED = "未连接到视频页，请刷新当前 B 站页面";

/**
 * Imperative state machine behind the Preact panel skeleton: polls the page controller,
 * queues boundary edits and keeps the edit-mode handshake in sync across both platforms.
 */
export class PanelController {
  readonly root: Document | ShadowRoot;
  readonly adapter: PanelMountAdapter;
  readonly P: PlayerCoreApi;
  active: ActiveInfo | null = null;
  current: PanelSnap | null = null;
  sending = false;
  polling = false;
  epoch = 0;
  recordRendered = "";
  renderedRoute = "";
  editControls: EditableControl[] = [];
  segRows: IndexedEl[] = [];
  segBars: IndexedEl[] = [];
  segFlags: IndexedEl[] = [];
  playheadEl: HTMLElement | null = null;
  hoveredIndex = -1;
  openEditIndex = -1;
  detailsOpen = false;
  problem = "";
  problemUntil = 0;
  problemTimer: ReturnType<typeof setTimeout> | null = null;
  editSeq = 0;
  editFlushing = false;
  queuedEdit: QueuedEdit | null = null;
  lastNotifiedEditing = false;
  seenEditingExitSeq = 0;
  disposed = false;

  constructor(adapter: PanelMountAdapter, P: PlayerCoreApi) {
    this.adapter = adapter;
    this.root = adapter.root;
    this.P = P;
  }

  el<T extends HTMLElement = HTMLButtonElement>(id: string): T {
    return this.root.getElementById(id) as T;
  }

  maybe<T extends HTMLElement = HTMLElement>(id: string): T | null {
    return (this.root.getElementById(id) as T | null) ?? null;
  }

  settings(): PanelSettings {
    return this.current?.settings || this.active?.settings || {};
  }

  render(): void {
    renderPanel(this);
  }

  renderRecords(force = false): void {
    renderRecords(this, force);
  }

  reconcileExternalEditExit(snap: PanelSnap | null | undefined): boolean {
    const seq = Number(snap?.editingExitSeq ?? snap?.player?.editingExitSeq ?? 0);
    if (Number.isFinite(seq) && seq > this.seenEditingExitSeq) {
      this.seenEditingExitSeq = seq;
      const stillEditing = Boolean(snap?.editingActive || snap?.editingMode);
      if (!stillEditing && (this.openEditIndex >= 0 || this.lastNotifiedEditing)) {
        this.openEditIndex = -1;
        this.lastNotifiedEditing = false;
        return true;
      }
    }
    return false;
  }

  isPanelEditingActive(): boolean {
    return this.openEditIndex >= 0 || Boolean(this.current?.editingActive);
  }

  isEditingMode(): boolean {
    const hasPending = pendingMarkStart(this.current) !== null;
    return this.isPanelEditingActive() || Boolean(this.current?.editingMode) || hasPending;
  }

  syncEditingState(nextActive: boolean, force = false): void {
    const normalized = Boolean(nextActive);
    if (!force && normalized === this.lastNotifiedEditing) {
      return;
    }
    this.lastNotifiedEditing = normalized;
    if (!this.current?.video || !this.active) {
      return;
    }
    Promise.resolve(
      this.adapter.command(this.active.tabId, {
        type: "BILISKIP_CONTROL",
        action: "SET_EDITING_STATE",
        route: this.current.video.route,
        active: normalized,
      }),
    )
      .then((res) => this.noteExitSeq(res))
      .catch(() => {});
  }

  private noteExitSeq(res: { ok?: boolean; data?: unknown } | undefined): void {
    if (this.disposed || !res?.ok || !res.data) {
      return;
    }
    const data = res.data as PanelSnap;
    const seq = Number(data.editingExitSeq ?? data.player?.editingExitSeq ?? 0);
    if (Number.isFinite(seq) && seq > this.seenEditingExitSeq) {
      this.seenEditingExitSeq = seq;
    }
  }

  clearProblemTimer(): void {
    if (this.problemTimer) {
      globalThis.clearTimeout?.(this.problemTimer);
      this.problemTimer = null;
    }
  }

  setProblem(text: string, ttlMs = 4000): void {
    this.clearProblemTimer();
    this.problem = text || "";
    this.problemUntil = this.problem && ttlMs > 0 ? Date.now() + ttlMs : 0;
    if (!this.problem || ttlMs <= 0 || this.disposed) {
      return;
    }
    if (typeof globalThis.setTimeout !== "function") {
      return;
    }
    this.problemTimer = globalThis.setTimeout(() => {
      this.problemTimer = null;
      if (this.problemExpired()) {
        this.problem = "";
        this.problemUntil = 0;
        this.render();
      }
    }, ttlMs + 20);
  }

  private problemExpired(): boolean {
    return (
      !this.disposed &&
      Boolean(this.problem) &&
      this.problemUntil > 0 &&
      Date.now() >= this.problemUntil
    );
  }

  async page(
    action: string,
    index?: number,
    extra: Record<string, unknown> = {},
  ): Promise<PanelSnap> {
    let result: { ok?: boolean; data?: unknown; error?: { message?: string } } | undefined;
    try {
      result = await this.adapter.command(this.active?.tabId, {
        type: "BILISKIP_CONTROL",
        action,
        route: this.current?.video?.route,
        recordToken: this.current?.recordToken || "",
        index,
        ...extra,
      });
    } catch {
      throw new Error(DISCONNECTED);
    }
    if (!result?.ok) {
      throw new Error(result?.error?.message || DISCONNECTED);
    }
    return result.data as PanelSnap;
  }

  private canPoll(): boolean {
    if (this.disposed || !this.active?.video) {
      return false;
    }
    return !this.polling && !this.sending && !this.editFlushing && !this.queuedEdit;
  }

  async poll(): Promise<void> {
    if (!this.canPoll()) {
      return;
    }
    this.polling = true;
    const started = this.epoch;
    try {
      const result = await this.page("state", undefined, {
        editing: this.isPanelEditingActive(),
        editingExitSeq: this.seenEditingExitSeq,
      });
      if (started === this.epoch && !this.editFlushing && !this.queuedEdit) {
        this.applyPolled(result);
      }
    } catch (error) {
      if (started === this.epoch) {
        this.current = null;
        this.setProblem(errorMessage(error), 0);
      }
    } finally {
      this.polling = false;
      this.render();
    }
  }

  private applyPolled(result: PanelSnap): void {
    this.current = result;
    const exitedExternally = this.reconcileExternalEditExit(result);
    this.lastNotifiedEditing = this.isPanelEditingActive();
    if (exitedExternally) {
      this.renderRecords(true);
    }
    if (this.problem && (this.problemUntil === 0 || Date.now() >= this.problemUntil)) {
      this.setProblem("");
    }
  }

  flushEditQueue(): void {
    if (this.disposed || this.editFlushing || !this.queuedEdit || !this.current?.video) {
      return;
    }
    this.editFlushing = true;
    void this.drainEdits();
  }

  private async drainEdits(): Promise<void> {
    try {
      while (!this.disposed && this.queuedEdit && this.current?.video) {
        const item = this.queuedEdit;
        this.queuedEdit = null;
        const sentSeq = this.editSeq;
        this.epoch++;
        if (!(await this.sendEdit(item, sentSeq))) {
          return;
        }
      }
    } finally {
      this.editFlushing = false;
      if (!this.disposed && this.queuedEdit && this.current?.video) {
        this.flushEditQueue();
      }
    }
  }

  private async sendEdit(item: QueuedEdit, sentSeq: number): Promise<boolean> {
    try {
      const result = await this.page("edit", item.index, {
        start: item.start,
        end: item.end,
        ...(typeof item.brand === "string" ? { brand: item.brand } : {}),
      });
      if (this.disposed) {
        return false;
      }
      if (!this.queuedEdit && this.editSeq === sentSeq) {
        this.current = result;
        this.render();
      }
      return true;
    } catch (error) {
      if (!this.disposed) {
        this.queuedEdit = null;
        this.setProblem(errorMessage(error));
        this.render();
      }
      return false;
    }
  }

  queueRapidEdit(index: number, nextStart: number, nextEnd: number, brand?: string): void {
    const record = this.current?.record;
    if (this.disposed || !this.current?.video || !record?.segments?.[index]) {
      return;
    }
    const brandPatch = typeof brand === "string" ? { brand } : {};
    const segments = record.segments.map((item, idx) =>
      idx === index
        ? { ...item, start: nextStart, end: nextEnd, ...brandPatch, edited: true, dismissed: false }
        : item,
    );
    const prevUpdated = record.updatedAt || record.createdAt || 0;
    const nextUpdated = Math.max(Date.now(), prevUpdated + 1);
    this.current = {
      ...this.current,
      record: { ...record, segments, localOnly: true, updatedAt: nextUpdated },
    };
    this.editSeq++;
    this.epoch++;
    this.setProblem("");
    this.queuedEdit = { index, start: nextStart, end: nextEnd, ...brandPatch };
    this.render();
    this.flushEditQueue();
  }

  async run(action: string, index?: number, extra?: Record<string, unknown>): Promise<void> {
    if (this.disposed || !this.current?.video || this.sending) {
      return;
    }
    this.sending = true;
    this.epoch++;
    this.setProblem("");
    this.render();
    try {
      this.current = await this.page(action, index, extra);
      this.reconcileExternalEditExit(this.current);
      this.lastNotifiedEditing = this.isPanelEditingActive();
    } catch (error) {
      this.setProblem(errorMessage(error));
    } finally {
      this.sending = false;
      this.render();
    }
  }

  toggleEdit(index: number): void {
    const nextOpen = this.openEditIndex === index ? -1 : index;
    this.openEditIndex = nextOpen;
    if (nextOpen < 0 && this.current) {
      const pending = this.current.pendingMarkStart;
      this.current = {
        ...this.current,
        editingActive: false,
        editingMode: typeof pending === "number" && Number.isFinite(pending) && pending >= 0,
      };
    }
    this.syncEditingState(nextOpen >= 0, nextOpen < 0);
    this.renderRecords(true);
    this.render();
  }

  async exitEditMode(): Promise<void> {
    if (!this.current?.video) {
      return;
    }
    const hasPending = pendingMarkStart(this.current) !== null;
    this.openEditIndex = -1;
    this.lastNotifiedEditing = false;
    const player = this.current.player;
    this.current = {
      ...this.current,
      editingActive: false,
      editingMode: false,
      pendingMarkStart: null,
      player: player
        ? { ...player, editingActive: false, editingMode: false, pendingMarkStart: null }
        : player,
    };
    this.renderRecords(true);
    this.render();
    if (hasPending) {
      await this.run("markCancel");
    }
    await this.run("SET_EDITING_STATE", undefined, { active: false });
  }

  start(): void {
    this.adapter
      .background({ type: "GET_ACTIVE" })
      .then(async (data) => {
        if (this.disposed) {
          return;
        }
        this.active = data as ActiveInfo;
        this.render();
        await this.poll();
      })
      .catch((error: unknown) => {
        this.setProblem(errorMessage(error), 0);
        this.render();
      });
  }

  dispose(): void {
    this.syncEditingState(false, this.isPanelEditingActive());
    this.disposed = true;
    this.epoch++;
    this.queuedEdit = null;
    this.clearProblemTimer();
  }
}
