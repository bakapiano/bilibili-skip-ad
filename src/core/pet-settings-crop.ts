import { CROP_SIZE, CROP_OUTPUT_SIZE, cropLayout, readCropImage } from "./pet-crop.js";

interface CropState {
  image: HTMLImageElement;
  release: () => void;
}

interface DragState {
  pointer: number;
  x: number;
  y: number;
  offsetX: number;
  offsetY: number;
}

export interface PetCropBindingArgs {
  doc: Document;
  view: Window & typeof globalThis;
  lifetime: AbortController;
  get: <T extends HTMLElement>(id: string) => T;
  on: (id: string, type: string, fn: (event: Event) => unknown) => void;
  persist: (patch: Record<string, unknown>) => Promise<void>;
}

interface CropController {
  crop: CropState | undefined;
  cropRevision: number;
  dragging: DragState | undefined;
  closeCrop: () => void;
  drawCrop: () => ReturnType<typeof cropLayout> | undefined;
}

function bindCropPointerDrag(
  ctrl: CropController,
  get: <T extends HTMLElement>(id: string) => T,
  on: (id: string, type: string, fn: (event: Event) => unknown) => void,
) {
  on("pet-crop-canvas", "pointerdown", (rawEvent) => {
    const event = rawEvent as PointerEvent;
    if (!ctrl.crop || event.button !== 0) {
      return;
    }
    const canvas = get<HTMLCanvasElement>("pet-crop-canvas");
    event.preventDefault();
    ctrl.dragging = {
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      offsetX: Number(get<HTMLInputElement>("pet-crop-x").value),
      offsetY: Number(get<HTMLInputElement>("pet-crop-y").value),
    };
    canvas.setPointerCapture(event.pointerId);
  });
  on("pet-crop-canvas", "pointermove", (rawEvent) => {
    const event = rawEvent as PointerEvent;
    if (!ctrl.dragging || event.pointerId !== ctrl.dragging.pointer) {
      return;
    }
    const ratio =
      CROP_SIZE / get<HTMLCanvasElement>("pet-crop-canvas").getBoundingClientRect().width;
    get<HTMLInputElement>("pet-crop-x").value = String(
      ctrl.dragging.offsetX + (event.clientX - ctrl.dragging.x) * ratio,
    );
    get<HTMLInputElement>("pet-crop-y").value = String(
      ctrl.dragging.offsetY + (event.clientY - ctrl.dragging.y) * ratio,
    );
    ctrl.drawCrop();
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    on("pet-crop-canvas", type, () => {
      ctrl.dragging = undefined;
    });
  }
}

export function bindPetCropControls({
  doc,
  view,
  lifetime,
  get,
  on,
  persist,
}: PetCropBindingArgs): { closeCrop: () => void } {
  const ctrl: CropController = {
    crop: undefined,
    cropRevision: 0,
    dragging: undefined,
    closeCrop() {
      ctrl.cropRevision++;
      ctrl.crop?.release();
      ctrl.crop = undefined;
      if (ctrl.dragging) {
        get<HTMLCanvasElement>("pet-crop-canvas").releasePointerCapture?.(ctrl.dragging.pointer);
      }
      ctrl.dragging = undefined;
      get("pet-crop-dialog").hidden = true;
      get<HTMLInputElement>("pet-image-file").value = "";
    },
    drawCrop() {
      if (!ctrl.crop) {
        return undefined;
      }
      const layout = cropLayout(
        ctrl.crop.image.naturalWidth,
        ctrl.crop.image.naturalHeight,
        Number(get<HTMLInputElement>("pet-crop-zoom").value),
        Number(get<HTMLInputElement>("pet-crop-x").value),
        Number(get<HTMLInputElement>("pet-crop-y").value),
      );
      get<HTMLInputElement>("pet-crop-x").value = String(layout.offsetX);
      get<HTMLInputElement>("pet-crop-y").value = String(layout.offsetY);
      const ctx = get<HTMLCanvasElement>("pet-crop-canvas").getContext("2d")!;
      ctx.clearRect(0, 0, CROP_SIZE, CROP_SIZE);
      ctx.drawImage(ctrl.crop.image, layout.x, layout.y, layout.width, layout.height);
      return layout;
    },
  };

  on("pet-image-file", "change", async () => {
    const file = get<HTMLInputElement>("pet-image-file").files?.[0];
    if (!file) {
      return;
    }
    ctrl.closeCrop();
    const attempt = ctrl.cropRevision;
    const decoded = await readCropImage(file, view);
    if (attempt !== ctrl.cropRevision || lifetime.signal.aborted) {
      decoded.release();
      return;
    }
    ctrl.crop = decoded;
    get<HTMLInputElement>("pet-crop-zoom").value = "1";
    get<HTMLInputElement>("pet-crop-x").value = "0";
    get<HTMLInputElement>("pet-crop-y").value = "0";
    get("pet-crop-dialog").hidden = false;
    ctrl.drawCrop();
    get<HTMLInputElement>("pet-crop-zoom").focus();
  });
  for (const id of ["pet-crop-zoom", "pet-crop-x", "pet-crop-y"]) {
    on(id, "input", () => ctrl.drawCrop());
  }
  on("pet-crop-fit", "click", () => {
    get<HTMLInputElement>("pet-crop-zoom").value = "1";
    get<HTMLInputElement>("pet-crop-x").value = "0";
    get<HTMLInputElement>("pet-crop-y").value = "0";
    ctrl.drawCrop();
  });
  on("pet-crop-cancel", "click", () => {
    ctrl.closeCrop();
    get<HTMLInputElement>("pet-image-file").focus();
  });
  on("pet-crop-dialog", "keydown", (event) => {
    if ((event as KeyboardEvent).key === "Escape") {
      event.stopPropagation();
      ctrl.closeCrop();
    }
  });
  on("pet-crop-save", "click", async () => {
    if (!ctrl.crop) {
      return;
    }
    const canvas = doc.createElement("canvas");
    const attempt = ctrl.cropRevision;
    canvas.width = CROP_OUTPUT_SIZE;
    canvas.height = CROP_OUTPUT_SIZE;
    const layout = ctrl.drawCrop()!;
    const ratio = CROP_OUTPUT_SIZE / CROP_SIZE;
    canvas
      .getContext("2d")!
      .drawImage(
        ctrl.crop.image,
        layout.x * ratio,
        layout.y * ratio,
        layout.width * ratio,
        layout.height * ratio,
      );
    await persist({ petImage: canvas.toDataURL("image/png") });
    if (attempt === ctrl.cropRevision && !lifetime.signal.aborted) {
      ctrl.closeCrop();
      get<HTMLInputElement>("pet-image-file").focus();
    }
  });

  bindCropPointerDrag(ctrl, get, on);
  return { closeCrop: ctrl.closeCrop };
}
