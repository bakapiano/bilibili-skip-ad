import { CROP_SIZE, CROP_OUTPUT_SIZE, cropLayout, readCropImage } from "./pet-crop.js";
function bindCropPointerDrag(ctrl, get, on) {
  on("pet-crop-canvas", "pointerdown", (rawEvent) => {
    const event = rawEvent;
    if (!ctrl.crop || event.button !== 0) {
      return;
    }
    const canvas = get("pet-crop-canvas");
    event.preventDefault();
    ctrl.dragging = {
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      offsetX: Number(get("pet-crop-x").value),
      offsetY: Number(get("pet-crop-y").value)
    };
    canvas.setPointerCapture(event.pointerId);
  });
  on("pet-crop-canvas", "pointermove", (rawEvent) => {
    const event = rawEvent;
    if (!ctrl.dragging || event.pointerId !== ctrl.dragging.pointer) {
      return;
    }
    const ratio = CROP_SIZE / get("pet-crop-canvas").getBoundingClientRect().width;
    get("pet-crop-x").value = String(
      ctrl.dragging.offsetX + (event.clientX - ctrl.dragging.x) * ratio
    );
    get("pet-crop-y").value = String(
      ctrl.dragging.offsetY + (event.clientY - ctrl.dragging.y) * ratio
    );
    ctrl.drawCrop();
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    on("pet-crop-canvas", type, () => {
      ctrl.dragging = void 0;
    });
  }
}
function bindPetCropControls({
  doc,
  view,
  lifetime,
  get,
  on,
  persist
}) {
  const ctrl = {
    crop: void 0,
    cropRevision: 0,
    dragging: void 0,
    closeCrop() {
      ctrl.cropRevision++;
      ctrl.crop?.release();
      ctrl.crop = void 0;
      if (ctrl.dragging) {
        get("pet-crop-canvas").releasePointerCapture?.(ctrl.dragging.pointer);
      }
      ctrl.dragging = void 0;
      get("pet-crop-dialog").hidden = true;
      get("pet-image-file").value = "";
    },
    drawCrop() {
      if (!ctrl.crop) {
        return void 0;
      }
      const layout = cropLayout(
        ctrl.crop.image.naturalWidth,
        ctrl.crop.image.naturalHeight,
        Number(get("pet-crop-zoom").value),
        Number(get("pet-crop-x").value),
        Number(get("pet-crop-y").value)
      );
      get("pet-crop-x").value = String(layout.offsetX);
      get("pet-crop-y").value = String(layout.offsetY);
      const ctx = get("pet-crop-canvas").getContext("2d");
      ctx.clearRect(0, 0, CROP_SIZE, CROP_SIZE);
      ctx.drawImage(ctrl.crop.image, layout.x, layout.y, layout.width, layout.height);
      return layout;
    }
  };
  on("pet-image-file", "change", async () => {
    const file = get("pet-image-file").files?.[0];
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
    get("pet-crop-zoom").value = "1";
    get("pet-crop-x").value = "0";
    get("pet-crop-y").value = "0";
    get("pet-crop-dialog").hidden = false;
    ctrl.drawCrop();
    get("pet-crop-zoom").focus();
  });
  for (const id of ["pet-crop-zoom", "pet-crop-x", "pet-crop-y"]) {
    on(id, "input", () => ctrl.drawCrop());
  }
  on("pet-crop-fit", "click", () => {
    get("pet-crop-zoom").value = "1";
    get("pet-crop-x").value = "0";
    get("pet-crop-y").value = "0";
    ctrl.drawCrop();
  });
  on("pet-crop-cancel", "click", () => {
    ctrl.closeCrop();
    get("pet-image-file").focus();
  });
  on("pet-crop-dialog", "keydown", (event) => {
    if (event.key === "Escape") {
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
    const layout = ctrl.drawCrop();
    const ratio = CROP_OUTPUT_SIZE / CROP_SIZE;
    canvas.getContext("2d").drawImage(
      ctrl.crop.image,
      layout.x * ratio,
      layout.y * ratio,
      layout.width * ratio,
      layout.height * ratio
    );
    await persist({ petImage: canvas.toDataURL("image/png") });
    if (attempt === ctrl.cropRevision && !lifetime.signal.aborted) {
      ctrl.closeCrop();
      get("pet-image-file").focus();
    }
  });
  bindCropPointerDrag(ctrl, get, on);
  return { closeCrop: ctrl.closeCrop };
}
export {
  bindPetCropControls
};
