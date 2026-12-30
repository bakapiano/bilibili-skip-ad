import type { JSX } from "preact";

const GEAR_ICON =
  "M6.8 1.5h2.4l.4 1.6c.4.1.8.3 1.1.5l1.5-.8 1.7 1.7-.8 1.5c.2.3.4.7.5 1.1l1.6.4v2.4l-1.6.4c-.1.4-.3.8-.5 1.1l.8 1.5-1.7 1.7-1.5-.8c-.3.2-.7.4-1.1.5l-.4 1.6H6.8l-.4-1.6c-.4-.1-.8-.3-1.1-.5l-1.5.8-1.7-1.7.8-1.5c-.2-.3-.4-.7-.5-1.1l-1.6-.4V6.8l1.6-.4c.1-.4.3-.8.5-1.1l-.8-1.5 1.7-1.7 1.5.8c.3-.2.7-.4 1.1-.5l.4-1.6zM8 5.6a2.4 2.4 0 1 0 0 4.8 2.4 2.4 0 0 0 0-4.8z";
const INFO_ICON =
  "M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zm-.75 3.1h1.5v1.4h-1.5V4.6zm0 2.5h1.5v4.3h-1.5V7.1z";

export interface PanelAppProps {
  /** Inline SVG markup for the logo; falls back to the packaged icon image. */
  brandIconHtml?: string;
}

function UiIcon({ path }: { path: string }): JSX.Element {
  return (
    <svg class="ui-icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}

function BrandIcon({ brandIconHtml }: PanelAppProps): JSX.Element {
  if (brandIconHtml) {
    return <span class="brand-icon" dangerouslySetInnerHTML={{ __html: brandIconHtml }} />;
  }
  return <img class="brand-icon" src="icons/icon.svg" alt="" width={20} height={20} />;
}

function PanelHeader({ brandIconHtml }: PanelAppProps): JSX.Element {
  return (
    <header>
      <BrandIcon brandIconHtml={brandIconHtml} />
      <h1>BiliSkip</h1>
      <span id="source">本地优先</span>
      <div class="header-controls">
        <div id="auto-skip-wrap" class="auto-skip-wrap">
          <button
            id="toggle"
            class="skip-switch"
            role="switch"
            aria-checked="false"
            type="button"
            disabled
          >
            自动跳过
          </button>
        </div>
        <div
          id="edit-mode-pill"
          class="edit-mode-pill"
          title="编辑中已暂停自动跳过，点击退出恢复"
          hidden
        >
          <span class="edit-mode-dot" aria-hidden="true" />
          <span class="edit-mode-label">编辑中</span>
          <button
            id="exit-edit-mode"
            class="edit-mode-exit"
            type="button"
            aria-label="退出编辑模式，恢复自动跳过"
          >
            退出
          </button>
        </div>
        <button id="options" class="icon-ghost" type="button" title="设置">
          <UiIcon path={GEAR_ICON} />
          <span>设置</span>
        </button>
      </div>
    </header>
  );
}

function StatusSections(): JSX.Element {
  return (
    <>
      <section id="status-bar" class="status-bar" aria-label="状态提示">
        <p id="status" role="status" aria-live="polite">
          正在连接视频页…
        </p>
        <div id="error-actions" class="error-actions" hidden />
      </section>
      <section id="playback-bar" class="playback-bar" aria-label="播放控制" hidden>
        <span id="playback-hint" class="playback-hint" />
        <div class="playback-actions">
          <button id="skip" class="chip-btn" type="button" disabled>
            跳过当前广告
          </button>
          <button id="undo" class="chip-btn" type="button" disabled>
            撤销跳过
          </button>
        </div>
      </section>
    </>
  );
}

function SegmentsSection(): JSX.Element {
  return (
    <section class="segments-section" aria-label="广告片段">
      <div id="meter-wrap" class="meter-wrap">
        <div class="meter-head">
          <span id="summary">广告标记</span>
          <span id="net-summary" class="net-summary" />
        </div>
        <div id="meter-flags" class="meter-flags" hidden />
        <div id="meter" aria-label="广告时间轴" />
      </div>
      <div id="segments" />
      <div id="bsb-sync-wrap" class="bsb-sync-wrap" hidden />
      <div id="manual-mark" class="manual-mark" hidden>
        <div class="manual-mark-row">
          <button id="mark-range" class="mark-btn" type="button">
            手动标记广告
          </button>
          <button id="mark-cancel" class="icon-ghost" type="button" hidden>
            取消
          </button>
        </div>
        <p id="mark-hint" class="mark-hint">
          快捷键 ; 开始或结束打点
        </p>
      </div>
    </section>
  );
}

function FooterSections(): JSX.Element {
  return (
    <>
      <section class="panel-footer" aria-label="分析与详情">
        <span id="footer-source" class="footer-source" />
        <div class="footer-actions">
          <button id="analyze" class="icon-ghost" type="button" disabled>
            分析当前视频
          </button>
          <button
            id="details-toggle"
            class="icon-ghost"
            type="button"
            aria-expanded="false"
            aria-controls="meta-details"
          >
            <UiIcon path={INFO_ICON} />
            <span>详细结果</span>
          </button>
        </div>
      </section>
      <section id="meta-details" class="meta-details" hidden>
        <p id="video-title">当前视频</p>
        <p id="meta" class="hint" />
        <div class="details-actions">
          <button id="refresh" class="chip-btn" type="button" disabled>
            读本地缓存
          </button>
          <button id="online" class="chip-btn" type="button" disabled>
            拉线上缓存
          </button>
          <button id="upload" class="chip-btn" type="button" hidden>
            上传线上缓存
          </button>
        </div>
        <p id="upload-status" class="hint" />
      </section>
    </>
  );
}

function ProblemLayer(): JSX.Element {
  return (
    <div id="problem-layer" class="problem-layer" hidden>
      <div class="problem-pill">
        <span id="problem" class="problem-text" role="alert" aria-live="polite" hidden />
        <button id="problem-close" class="problem-close" type="button" aria-label="关闭提示">
          ×
        </button>
      </div>
    </div>
  );
}

/**
 * Static panel skeleton shared by the Chrome toolbar popup, the Chrome player drawer and the
 * Tampermonkey drawer. It renders once; `PanelController` then owns all live DOM updates.
 */
export function PanelApp({ brandIconHtml }: PanelAppProps): JSX.Element {
  return (
    <main aria-label="BiliSkip 广告跳过">
      <PanelHeader brandIconHtml={brandIconHtml} />
      <StatusSections />
      <SegmentsSection />
      <FooterSections />
      <ProblemLayer />
    </main>
  );
}
