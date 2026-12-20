import type { JSX, RefObject } from "preact";

export interface PetSectionProps {
  hidden: boolean;
  hostRef: RefObject<HTMLDivElement | null>;
}

export function PetSection({ hidden, hostRef }: PetSectionProps): JSX.Element {
  return (
    <section id="pet-section" hidden={hidden}>
      <div id="pet-settings" ref={hostRef} />
    </section>
  );
}
