// "Watched" rule (UPDATE 2e) — codified, single source of truth.
//
//  - Movie / episode : progress_fraction >= 0.90 OR manual_mark_watched.
//  - Series          : watched when the last episode of the latest season has
//                      progress_fraction >= 0.90 (documented in DECISIONS.md).
//  - Rewatch         : reaching 0.90 again increments watch_count and updates
//                      last_watched_at but never resets completed_at.
//  - Continue Watching excludes isWatched() === true.

export interface WatchStateRow {
  progress_fraction: number;
  manual_mark_watched: number | boolean;
  completed_at: number | null;
}

export const WATCHED_FRACTION = 0.9;
export const CONTINUE_MIN_FRACTION = 0.05;

export function isWatchedItem(row: Pick<WatchStateRow, "progress_fraction" | "manual_mark_watched">): boolean {
  const manual = row.manual_mark_watched === 1 || row.manual_mark_watched === true;
  return row.progress_fraction >= WATCHED_FRACTION || manual;
}

/** A series is "caught up" when the last episode of its latest season is
 *  watched. `episodes` must be the latest season's episodes in order. */
export function isSeriesWatched(episodes: { progress_fraction: number; manual_mark_watched: number | boolean }[]): boolean {
  if (episodes.length === 0) return false;
  return isWatchedItem(episodes[episodes.length - 1]);
}

/** Continue Watching membership: 0.05 < progress < 0.9 and not finished. */
export function isContinueWatching(progressFraction: number, manualMarked = false): boolean {
  if (manualMarked) return false;
  return progressFraction > CONTINUE_MIN_FRACTION && progressFraction < WATCHED_FRACTION;
}

/** Watch Next: first episode after the last watched one that is not watched. */
export function nextUnwatchedEpisode<T extends { episode: number; progress_fraction: number; manual_mark_watched: number | boolean }>(
  episodes: T[],
): T | null {
  const sorted = [...episodes].sort((a, b) => a.episode - b.episode);
  const lastWatched = [...sorted].reverse().find((e) => isWatchedItem(e));
  if (!lastWatched) return sorted[0] ?? null;
  return sorted.find((e) => e.episode > lastWatched.episode && !isWatchedItem(e)) ?? null;
}

/** Apply a rewatch: bumps watch_count, keeps completed_at from the first pass. */
export function applyRewatch(row: { watch_count: number; completed_at: number | null; last_watched_at: number }, now: number): void {
  row.watch_count += 1;
  row.last_watched_at = now;
  if (row.completed_at === null) row.completed_at = now;
}
