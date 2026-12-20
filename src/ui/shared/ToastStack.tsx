import type { ToastItem } from "../types";
import { ToastStatusIcon } from "./icons";

export interface ToastStackProps {
  toasts: ToastItem[];
  onPause: (id: number) => void;
  onResume: (id: number) => void;
  onDismiss: (id: number) => void;
}

export function ToastStack({ toasts, onPause, onResume, onDismiss }: ToastStackProps) {
  return (
    <div
      id="notice"
      role="status"
      aria-live="polite"
      class={`bs-toast-stack bs-notice${toasts.some((item) => item.error) ? " error" : ""}`}
      hidden={!toasts.length}
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          class={`bs-toast${toast.error ? " error" : ""}`}
          data-toast-state={toast.error ? "error" : "info"}
          onMouseEnter={() => onPause(toast.id)}
          onMouseLeave={() => onResume(toast.id)}
          onFocusIn={() => onPause(toast.id)}
          onFocusOut={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              onResume(toast.id);
            }
          }}
        >
          <ToastStatusIcon error={toast.error} />
          <span class="bs-toast-text">{toast.text}</span>
          <button
            type="button"
            class="bs-toast-close"
            aria-label="关闭提示"
            onClick={() => onDismiss(toast.id)}
          >
            <svg
              viewBox="0 0 12 12"
              fill="none"
              stroke="currentColor"
              stroke-width="1.6"
              stroke-linecap="round"
              aria-hidden="true"
              focusable="false"
            >
              <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" />
            </svg>
          </button>
        </div>
      ))}
    </div>
  );
}
