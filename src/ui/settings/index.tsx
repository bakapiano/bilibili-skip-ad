import { render } from "preact";
import type { SettingsUiAdapter } from "../types";
import { SettingsApp } from "./SettingsApp";
import type { SettingsControllerHandle } from "./SettingsApp";

export { SettingsApp };
export type { SettingsUiAdapter };

export interface MountedSettingsHandle {
  reload: () => Promise<void>;
  resetTab: () => void;
  destroy: () => void;
}

export function mountSettingsApp(
  container: HTMLElement | null,
  adapter: SettingsUiAdapter,
  options: { themeTarget?: HTMLElement | null } = {},
): MountedSettingsHandle {
  if (!container) {
    return {
      reload: () => Promise.resolve(),
      resetTab() {},
      destroy() {},
    };
  }
  const target = options.themeTarget || container.ownerDocument?.documentElement || container;
  const controllerRef: { current: SettingsControllerHandle | null } = { current: null };
  render(
    <SettingsApp adapter={adapter} rootEl={target} controllerRef={controllerRef} />,
    container,
  );
  return {
    reload: () => controllerRef.current?.reload() ?? Promise.resolve(),
    resetTab: () => controllerRef.current?.resetTab(),
    destroy() {
      render(null, container);
    },
  };
}
