import { Tile } from "./Tile";

export function Shelf({ title, items, subtitle }: { title: string; items: any[]; subtitle?: string }) {
  if (!items || items.length === 0) return null;
  return (
    <section class="shelf">
      <div class="shelf-head">
        <div>
          <h2 class="shelf-title">{title}</h2>
          {subtitle && <div class="shelf-sub">{subtitle}</div>}
        </div>
      </div>
      <div class="row-scroll">
        {items.map((it, i) => <Tile key={i} item={it} class="w-36 sm:w-44" />)}
      </div>
    </section>
  );
}