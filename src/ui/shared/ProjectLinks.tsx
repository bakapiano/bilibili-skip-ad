import { ICON_GITHUB, ICON_HOME, Icon } from "./icons";

export function ProjectLinks({ cls }: { cls: string }) {
  return (
    <nav class={cls} aria-label="项目链接">
      <a
        class="bs-project-link"
        href="https://biliskipad.bakapiano.com/"
        target="_blank"
        rel="noopener noreferrer"
      >
        <svg
          class="bs-icon bs-icon-stroke"
          viewBox="0 0 24 24"
          aria-hidden="true"
          focusable="false"
        >
          <path d={ICON_HOME} />
        </svg>
        <span>项目主页</span>
      </a>
      <a
        class="bs-project-link"
        href="https://github.com/bakapiano/bilibili-skip-ad"
        target="_blank"
        rel="noopener noreferrer"
        aria-label="GitHub 仓库"
        title="GitHub 仓库"
      >
        <Icon path={ICON_GITHUB} cls="bs-icon" />
        <span>GitHub</span>
      </a>
    </nav>
  );
}
