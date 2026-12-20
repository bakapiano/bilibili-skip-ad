export interface AsrAvailabilityState {
  status: string;
  message: string;
}

export interface AsrAvailabilityLike {
  state: AsrAvailabilityState;
  subscribe: (listener: (state: AsrAvailabilityState) => void) => () => void;
  load: (options?: { retry?: boolean }) => Promise<unknown>;
}

export function bindAsrAvailability(
  root: Document | ShadowRoot,
  availability: AsrAvailabilityLike,
): () => void {
  const get = <T extends HTMLElement = HTMLElement>(id: string): T => {
    const element = root.getElementById(id);
    if (!element) {
      throw new Error(`Missing ASR element: #${id}`);
    }
    return element as T;
  };
  const retry = get<HTMLButtonElement>("check-asr-resources");
  const render = (): void => {
    const { status, message } = availability.state;
    const paused = status === "checking" || status === "unavailable";
    const statusEl = get<HTMLElement>("asr-resource-status");
    statusEl.textContent = message;
    statusEl.dataset.state = status;
    get<HTMLInputElement>("setting-asrEnabled").disabled = paused;
    get<HTMLFieldSetElement>("asr-resource-controls").disabled = paused;
    retry.disabled = status === "checking";
    retry.textContent = status === "unavailable" ? "重新检查资源" : "检查转写资源";
  };
  const check = (event: MouseEvent): void => {
    if (event.isTrusted) {
      // The gate publishes a safe explanation; UI retries never escape as unhandled rejections.
      availability.load({ retry: true }).catch(() => {});
    }
  };
  const unsubscribe = availability.subscribe(render);
  retry.addEventListener("click", check);
  render();
  return () => {
    unsubscribe();
    retry.removeEventListener("click", check);
  };
}
