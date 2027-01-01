import { Icon } from "./Icon";

export function Hero({ item, onPlay, onDetails }: { item: any; onPlay?: () => void; onDetails?: () => void }) {
  if (!item) return null;
  const title = item.title || item.name || "Untitled";
  const backdrop = item.backdrop || item.backdropUrl || item.poster;
  const year = item.year;
  const runtime = item.runtimeMinutes;
  const rating = item.mpaa || item.rating;
  return (
    <section class="hero mb-6" aria-label={title}>
      {backdrop && <img class="backdrop" src={backdrop} alt="" loading="eager" decoding="async" />}
      <div class="scrim" />
      <div class="content">
        <div class="hero-kicker">Featured</div>
        <h1 class="hero-title">{title}</h1>
        <div class="hero-meta">
          {year && <span>{year}</span>}
          {runtime && <span>{runtime} min</span>}
          {rating && <span class="badge badge-accent">{rating}</span>}
          {item.status && <span class="badge">{item.status}</span>}
        </div>
        {item.overview && <p class="hero-overview">{item.overview}</p>}
        <div class="hero-actions">
          <button class="btn btn-primary btn-lg" onClick={onPlay}>
            <Icon name="play" size={20} /> Watch
          </button>
          <button class="btn btn-secondary" onClick={onDetails}>More info</button>
        </div>
      </div>
    </section>
  );
}
