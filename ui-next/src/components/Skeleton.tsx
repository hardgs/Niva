export function Skeleton({ className = "h-40 w-32" }: { className?: string }) {
  return <div class={`skel ${className}`} aria-hidden="true" />;
}