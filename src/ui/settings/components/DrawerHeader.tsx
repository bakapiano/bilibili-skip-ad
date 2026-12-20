import type { JSX } from "preact";
import { BUILD_VERSION } from "../../../../extension/lib/constants.js";
import { BrandLogo, Icon, NAV_ITEMS } from "../../shared/icons";
import { ProjectLinks } from "../../shared/ProjectLinks";
import type { NavSectionId, SaveUiState, SettingsUiAdapter } from "../../types";

export interface DrawerHeaderProps {
  activeTab: NavSectionId;
  onSelectTab: (id: NavSectionId) => void;
  onBack?: () => void;
  saveUi: SaveUiState;
  onRetrySave: (event: Event) => void;
}

export function DrawerHeader({
  activeTab,
  onSelectTab,
  onBack,
  saveUi,
  onRetrySave,
}: DrawerHeaderProps): JSX.Element {
  return (
    <>
      <header class="bs-drawer-top">
        <button
          id="back-to-video"
          type="button"
          class="bs-back-btn"
          onClick={(e) => {
            if (e.isTrusted) {
              onBack?.();
            }
          }}
        >
          ← 当前视频
        </button>
        <span style={{ fontWeight: 600, fontSize: "12.5px" }}>设置</span>
        <div class="bs-save-state" style={{ marginLeft: "auto" }}>
          <span
            id="settings-status"
            role="status"
            aria-live="polite"
            class={`bs-save-pill${saveUi.error ? " error" : ""}`}
            data-state={saveUi.state}
            hidden={!saveUi.text}
          >
            {saveUi.text}
          </span>
          <button
            id="retry-save"
            type="button"
            class="bs-btn bs-btn-sm"
            hidden={!saveUi.hasFailed}
            onClick={onRetrySave}
          >
            重试
          </button>
        </div>
      </header>
      <nav class="bs-drawer-tabs" aria-label="设置分区">
        {NAV_ITEMS.map((item) => (
          <button
            key={item.id}
            id={`jump-${item.id}`}
            type="button"
            class="bs-drawer-tab"
            aria-current={activeTab === item.id ? "page" : undefined}
            onClick={(e) => {
              if (e.isTrusted) {
                onSelectTab(item.id);
              }
            }}
          >
            <Icon path={item.icon} />
            <span>{item.label}</span>
          </button>
        ))}
      </nav>
    </>
  );
}

export function DrawerFooter({ adapter }: { adapter: SettingsUiAdapter }): JSX.Element {
  return (
    <footer class="bs-drawer-footer">
      <div class="bs-drawer-brand">
        <BrandLogo adapter={adapter} cls="bs-drawer-logo" size={18} />
        <span class="bs-drawer-ver">v{adapter.version || BUILD_VERSION}</span>
      </div>
      <ProjectLinks cls="bs-drawer-links" />
    </footer>
  );
}
