import type { JSX } from "preact";
import { BUILD_VERSION } from "../../../../extension/lib/constants.js";
import { BrandLogo, Icon, NAV_ITEMS } from "../../shared/icons";
import { ProjectLinks } from "../../shared/ProjectLinks";
import type { NavSectionId } from "../../types";

export interface SidebarProps {
  activeTab: NavSectionId;
  onSelectTab: (id: NavSectionId) => void;
  brandIconSrc?: string;
  brandIconHtml?: string;
  version?: string;
}

export function Sidebar({
  activeTab,
  onSelectTab,
  brandIconSrc,
  brandIconHtml,
  version,
}: SidebarProps): JSX.Element {
  return (
    <aside class="bs-sidebar">
      <div class="bs-brand">
        <BrandLogo adapter={{ brandIconSrc, brandIconHtml }} cls="bs-brand-logo" size={24} />
        <div>
          <div class="bs-brand-name">BiliSkip</div>
          <div class="bs-brand-ver">v{version || BUILD_VERSION}</div>
        </div>
      </div>
      <nav id="settings-nav" class="bs-nav" aria-label="设置分区">
        {NAV_ITEMS.map((item) => (
          <button
            key={item.id}
            id={`nav-${item.id}`}
            type="button"
            class="bs-nav-item"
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
      <ProjectLinks cls="bs-sidebar-links" />
    </aside>
  );
}
