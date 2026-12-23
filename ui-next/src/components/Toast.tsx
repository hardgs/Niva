import { toastMsg } from "@/lib/state";

export function Toast() {
  const m = toastMsg.value;
  if (!m) return null;
  const isError = /fail|error|expired/i.test(m);
  const isOk = /sign|done|saved|added/i.test(m);
  return (
    <div class={`toast ${isError ? "toast-error" : isOk ? "toast-ok" : ""}`} role="status" aria-live="polite">
      {m}
    </div>
  );
}