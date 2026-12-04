import { useCallback, useRef, useState, type ReactNode } from "react";
import {
  Toast,
  type ToastData,
  type ToastVariant,
} from "@renderer/components/ui/Toast";
import { ToastContext, type ShowToast } from "./useToast";

const AUTO_DISMISS_MS: Record<ToastVariant, number> = {
  success: 4000,
  info: 4000,
  error: 15000,
};

export function ToastProvider({
  children,
}: {
  children: ReactNode;
}): React.JSX.Element {
  const [toasts, setToasts] = useState<ToastData[]>([]);
  const nextId = useRef(0);

  const dismiss = useCallback((id: string) => {
    setToasts((current) => current.filter((t) => t.id !== id));
  }, []);

  const show = useCallback<ShowToast>(
    (variant, message, options) => {
      const id = String(nextId.current++);
      setToasts((current) => [
        ...current,
        {
          id,
          variant,
          message,
          action: options?.action,
          durationMs: options?.durationMs,
        },
      ]);
      const timeout = options?.durationMs ?? AUTO_DISMISS_MS[variant];
      setTimeout(() => dismiss(id), timeout);
    },
    [dismiss],
  );

  return (
    <ToastContext.Provider value={show}>
      {children}
      <div className="fixed bottom-4 right-4 z-[60] flex flex-col gap-2 items-end">
        {toasts.map((t) => (
          <Toast key={t.id} {...t} onDismiss={dismiss} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}
