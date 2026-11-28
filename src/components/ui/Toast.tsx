"use client";

import { useEffect } from "react";

export type ToastItem = { id: string; title: string; text: string };

const VISIBLE_MS = 5000;

function ToastView({ toast, onDone }: { toast: ToastItem; onDone: (id: string) => void }) {
  useEffect(() => {
    const timer = setTimeout(() => onDone(toast.id), VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [toast.id, onDone]);
  return (
    <div className="ui-toast">
      <span className="ui-toast__icon" aria-hidden="true">✓</span>
      <div className="ui-toast__body">
        <p className="ui-toast__title">{toast.title}</p>
        <p className="ui-toast__text">{toast.text}</p>
      </div>
    </div>
  );
}

/** Stack of "VoiceOS just did X" moments. Each auto-dismisses after 5 s. Announced politely to screen readers. */
export default function ToastStack({ toasts, onDone }: { toasts: ToastItem[]; onDone: (id: string) => void }) {
  return (
    <div className="ui-toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <ToastView key={t.id} toast={t} onDone={onDone} />
      ))}
    </div>
  );
}
