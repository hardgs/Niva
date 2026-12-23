export function Empty({ icon = "🎬", title, hint, action }: { icon?: string; title: string; hint?: string; action?: { label: string; onClick: () => void } }) {
  return (
    <div class="empty" role="status">
      <div class="empty-icon" aria-hidden="true">{icon}</div>
      <h3 class="text-lg font-semibold text-[var(--text)]">{title}</h3>
      {hint && <p class="text-sm max-w-md">{hint}</p>}
      {action && <button class="btn btn-primary btn-small mt-2" onClick={action.onClick}>{action.label}</button>}
    </div>
  );
}