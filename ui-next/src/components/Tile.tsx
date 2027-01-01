import { useLocation } from "preact-iso";
import { initials } from "@/lib/format";

export function Tile({ item, class: className }: { item: any; class?: string }) {
  const { route } = useLocation();
  const title = item.title || item.name || "Untitled";
  const poster = item.poster || item.posterUrl;
  const id = item.id || item.catalogId || item.imdbId;
  return (
    <button class={`tile ${className || ""}`.trim()} onClick={() => route("/title/" + encodeURIComponent(id))} aria-label={title}>
      <div class="tile-poster">
        {poster
          ? <img src={poster} alt={title} loading="lazy" decoding="async" />
          : <div class="tile-fallback">{initials(title)}</div>}
      </div>
      <div class="tile-body">
        <div class="tile-title line-clamp-2">{title}</div>
        {item.year && <div class="tile-meta">{item.year}</div>}
      </div>
    </button>
  );
}
