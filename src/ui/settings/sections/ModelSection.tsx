import type { JSX } from "preact";
import type { SettingsModel } from "../../types";
import { GatewayCard } from "../components/GatewayCard";
import type { GatewayConfigHook } from "../hooks/useGatewayConfig";

export interface ModelSectionProps {
  hidden: boolean;
  gw: GatewayConfigHook;
  settings: SettingsModel;
  isDrawer: boolean;
  setNoticeState: (next: { text: string; error: boolean }) => void;
}

export function ModelSection({
  hidden,
  gw,
  settings,
  isDrawer,
  setNoticeState,
}: ModelSectionProps): JSX.Element {
  return (
    <section id="model-section" hidden={hidden}>
      <GatewayCard
        gw={gw}
        settings={settings}
        isDrawer={isDrawer}
        setNoticeState={setNoticeState}
      />
    </section>
  );
}
