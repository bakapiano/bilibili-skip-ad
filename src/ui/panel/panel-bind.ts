import type { PanelController } from "./panel-controller";
import { onTrusted } from "./panel-dom";
import { ACTION_NAMES } from "./panel-types";

/** Wires the static skeleton controls to the controller (trusted events only). */
export function bindPanelControls(c: PanelController): void {
  for (const action of ACTION_NAMES) {
    onTrusted(c.el(action), "click", () => {
      void c.run(action === "analyze" && c.current?.analyzing ? "cancel" : action);
    });
  }
  onTrusted(c.el("options"), "click", () => {
    void c.adapter.openOptions();
  });
  const details = c.maybe("details-toggle");
  if (details) {
    onTrusted(details, "click", () => {
      c.detailsOpen = !c.detailsOpen;
      c.render();
    });
  }
  bindManualMark(c);
  const problemClose = c.maybe("problem-close");
  if (problemClose) {
    onTrusted(problemClose, "click", () => {
      c.setProblem("");
      c.render();
    });
  }
  const exitEdit = c.maybe("exit-edit-mode");
  if (exitEdit) {
    onTrusted(exitEdit, "click", () => c.exitEditMode());
  }
}

function bindManualMark(c: PanelController): void {
  const markRange = c.maybe("mark-range");
  if (markRange) {
    onTrusted(markRange, "click", () => {
      if (c.current?.video) {
        void c.run("markToggle");
      }
    });
  }
  const markCancel = c.maybe("mark-cancel");
  if (markCancel) {
    onTrusted(markCancel, "click", () => {
      if (c.current?.video) {
        void c.run("markCancel");
      }
    });
  }
}
