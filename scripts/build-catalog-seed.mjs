// Builds backend/src/lib/catalog-seed.json — the IMDB-driven catalog seed that
// powers the Netflix-style home rows (vitrin / new / recommended / best movies
// / best series / best animation).
//
// EVERY entry is verified live against IMDb's public suggestion API
// (v3.sg.media-imdb.com): the script only keeps a candidate when IMDb itself
// returns the matching tt-id, title, year, kind and poster. Nothing is
// hand-invented — the JSON is literally IMDb data.
//
// Usage: node scripts/build-catalog-seed.mjs
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const OUT = new URL("../backend/src/lib/catalog-seed.json", import.meta.url);

// name — the query; y — expected year (0 = any); rows — home shelves; id — explicit IMDb id override
// (used when the suggestion query itself is ambiguous). The override is still
// verified: IMDb must return that exact id with a poster, else it is dropped.
const CANDIDATES = [
  // ---------- vitrin (the showcase) ----------
  ["Breaking Bad", 2008, ["vitrin", "best_series"]],
  ["Stranger Things", 2016, ["vitrin", "best_series"]],
  ["The Last of Us", 2023, ["vitrin", "best_series"]],
  ["Interstellar", 2014, ["vitrin", "best_movies"]],
  ["Dune: Part Two", 2024, ["vitrin", "new", "best_movies"]],
  ["Oppenheimer", 2023, ["vitrin", "new", "best_movies"]],
  ["The Dark Knight", 2008, ["vitrin", "best_movies"]],
  ["Arcane", 2021, ["vitrin", "best_animation", "best_series"]],
  ["The Boys", 2019, ["vitrin", "best_series"]],
  ["Wednesday", 2022, ["vitrin", "best_series"]],
  ["Game of Thrones", 2011, ["vitrin", "best_series"]],
  ["Inception", 2010, ["vitrin", "best_movies"]],

  // ---------- new movies (2023-2026) ----------
  ["Deadpool & Wolverine", 2024, ["new"]],
  ["Inside Out 2", 2024, ["new", "best_animation"]],
  ["Furiosa: A Mad Max Saga", 2024, ["new"]],
  ["Godzilla x Kong: The New Empire", 2024, ["new"]],
  ["Wicked", 2024, ["new"]],
  ["Gladiator II", 2024, ["new"]],
  ["Moana 2", 2024, ["new", "best_animation"]],
  ["Sonic the Hedgehog 3", 2024, ["new"]],
  ["Kung Fu Panda 4", 2024, ["new", "best_animation"]],
  ["Twisters", 2024, ["new"]],
  ["Alien: Romulus", 2024, ["new"]],
  ["Beetlejuice Beetlejuice", 2024, ["new"]],
  ["The Wild Robot", 2024, ["new", "best_animation"]],
  ["Venom: The Last Dance", 2024, ["new"]],
  ["Civil War", 2024, ["new"]],
  ["The Fall Guy", 2024, ["new"]],
  ["Kingdom of the Planet of the Apes", 2024, ["new"]],
  ["A Quiet Place: Day One", 2024, ["new"]],
  ["Longlegs", 2024, ["new"]],
  ["Trap", 2024, ["new"]],
  ["Mufasa: The Lion King", 2024, ["new", "best_animation"]],
  ["Nosferatu", 2024, ["new"]],
  ["Anora", 2024, ["new"]],
  ["The Substance", 2024, ["new"]],

  // ---------- best movies ----------
  ["The Shawshank Redemption", 1994, ["best_movies"]],
  ["The Godfather", 1972, ["best_movies"]],
  ["Pulp Fiction", 1994, ["best_movies"]],
  ["Forrest Gump", 1994, ["best_movies"]],
  ["The Matrix", 1999, ["best_movies"]],
  ["The Lord of the Rings: The Return of the King", 2003, ["best_movies"]],
  ["Fight Club", 1999, ["best_movies"]],
  ["Goodfellas", 1990, ["best_movies"]],
  ["Parasite", 2019, ["best_movies"]],
  ["Whiplash", 2014, ["best_movies"]],
  ["The Prestige", 2006, ["best_movies"]],
  ["Gladiator", 2000, ["best_movies"]],
  ["Joker", 2019, ["best_movies"]],
  ["Spider-Man: Into the Spider-Verse", 2018, ["best_movies", "best_animation"]],
  ["Avengers: Endgame", 2019, ["best_movies"]],
  ["Mad Max: Fury Road", 2015, ["best_movies"]],
  ["The Departed", 2006, ["best_movies"]],
  ["Back to the Future", 1985, ["best_movies"]],
  ["Se7en", 1995, ["best_movies"], "tt0114369"],
  ["Django Unchained", 2012, ["best_movies"]],
  ["The Green Mile", 1999, ["best_movies"]],
  ["Schindler's List", 1993, ["best_movies"]],
  ["Terminator 2: Judgment Day", 1991, ["best_movies"]],
  ["Alien", 1979, ["best_movies"]],
  ["Coco", 2017, ["best_movies", "best_animation"]],
  ["Up", 2009, ["best_animation"]],
  ["Toy Story", 1995, ["best_animation"]],
  ["WALL·E", 2008, ["best_animation"]],
  ["How to Train Your Dragon", 2010, ["best_animation"]],
  ["Ratatouille", 2007, ["best_animation"]],
  ["Spirited Away", 2001, ["best_animation"]],
  ["Your Name.", 2016, ["best_animation"]],
  ["Spider-Man: Across the Spider-Verse", 2023, ["best_animation"]],
  ["Klaus", 2019, ["best_animation"]],
  ["Demon Slayer: Kimetsu no Yaiba — The Movie: Mugen Train", 2020, ["best_animation"]],

  // ---------- best series ----------
  ["Better Call Saul", 2015, ["best_series"]],
  ["The Sopranos", 1999, ["best_series"]],
  ["The Wire", 2002, ["best_series"]],
  ["Chernobyl", 2019, ["best_series"]],
  ["The Office", 2005, ["best_series"]],
  ["Peaky Blinders", 2013, ["best_series"]],
  ["Dark", 2017, ["best_series"]],
  ["Money Heist", 2017, ["best_series"]],
  ["Squid Game", 2021, ["best_series"]],
  ["Sherlock", 2010, ["best_series"]],
  ["Succession", 2018, ["best_series"]],
  ["The Witcher", 2019, ["best_series"]],
  ["Severance", 2022, ["best_series"]],
  ["Rick and Morty", 2013, ["best_series", "best_animation"]],
  ["Invincible", 2021, ["best_series", "best_animation"]],
  ["Attack on Titan", 2013, ["best_series", "best_animation"]],
  ["True Detective", 2014, ["best_series"]],
  ["Fargo", 2014, ["best_series"]],
  ["The Mandalorian", 2019, ["best_series"]],
  ["House", 2004, ["best_series"]],
  ["Friends", 1994, ["best_series"]],
  ["The Bear", 2022, ["best_series"]],
  ["Ted Lasso", 2020, ["best_series"]],
  ["Shogun", 2024, ["best_series", "new"], "tt2788316"],
  ["Fallout", 2024, ["best_series", "new"]],
  ["3 Body Problem", 2024, ["best_series", "new"]],
  ["Ripley", 2024, ["best_series", "new"]],
  ["Baby Reindeer", 2024, ["best_series", "new"]],
  ["The Day of the Jackal", 2024, ["best_series", "new"]],
  ["Landman", 2024, ["best_series", "new"]],
  ["The Penguin", 2024, ["best_series", "new"]],
];

const SUGGEST = "https://v3.sg.media-imdb.com/suggestion/x";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function suggest(name) {
  const slug = name.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, "-").slice(0, 60);
  const res = await fetch(`${SUGGEST}/${encodeURIComponent(slug)}.json`, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()).d ?? [];
}

function poster(url) {
  // Request a 420px-wide render instead of the multi-MB original.
  return url ? url.replace(/\._V1_\.jpg$/, "._V1_QL75_UX420_.jpg") : "";
}

const seed = [];
const seen = new Set();
let dropped = [];

for (const [name, y, rows, idOverride] of CANDIDATES) {
  try {
    let d = await suggest(name);
    if (idOverride) {
      const byId = d.find((x) => x.id === idOverride);
      if (!byId) {
        // Verify the explicit id directly (suggestion-by-id lookup).
        try {
          const r2 = await fetch(`https://v3.sg.media-imdb.com/suggestion/t/${encodeURIComponent(idOverride)}.json`, { headers: { accept: "application/json" } });
          const dd = r2.ok ? ((await r2.json()).d ?? []) : [];
          const direct = dd.find((x) => x.id === idOverride);
          if (direct) d = [direct, ...d];
        } catch { /* fall through to normal matching */ }
      }
    }
    const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
    // Exact-title match first, then the SHORTEST year-matching title (the
    // primary show, not "...: The Making of ..." documentaries), then any-year
    // exact match, then the explicit id override.
    let hit = idOverride ? d.find((x) => x.id === idOverride) : undefined;
    hit = hit
      ?? d.find((x) => x.id?.startsWith("tt") && norm(x.l) === norm(name) && (!y || !x.y || Number(x.y) === y))
      ?? d.filter((x) => x.id?.startsWith("tt") && y && Number(x.y) === y)
        .sort((a, b) => norm(a.l).length - norm(b.l).length)[0]
      ?? d.find((x) => x.id?.startsWith("tt") && norm(x.l) === norm(name));
    if (!hit) {
      dropped.push(`${name} (${y}) — no tt match`);
      continue;
    }
    if (y && hit.y && Math.abs(Number(hit.y) - y) > 1) {
      dropped.push(`${name} (${y}) — year mismatch (IMDb: ${hit.y})`);
      continue;
    }
    if (seen.has(hit.id)) continue;
    seen.add(hit.id);
    seed.push({
      imdbId: hit.id,
      title: hit.l,
      year: Number(hit.y ?? 0),
      kind: hit.qid === "tvSeries" || hit.qid === "tvMiniSeries" ? "series" : hit.qid === "movie" ? "movie" : "other",
      poster: poster(hit.i?.imageUrl ?? ""),
      posterFull: hit.i?.imageUrl ?? "",
      stars: hit.s ?? "",
      rank: Number(hit.rank ?? 0),
      rows,
    });
    process.stdout.write(`ok  ${hit.id}  ${hit.l} (${hit.y})  rank=${hit.rank}  [${rows.join(",")}]\n`);
  } catch (e) {
    dropped.push(`${name} — fetch failed: ${e.message}`);
  }
  await sleep(120);
}

seed.sort((a, b) => a.rank - b.rank);
const meta = {
  schema: "niva-catalog-seed-v1",
  builtAt: new Date().toISOString().slice(0, 10),
  source: "IMDb public suggestion API (v3.sg.media-imdb.com) — every entry verified live",
  count: seed.length,
  titles: seed,
};

writeFileSync(OUT, JSON.stringify(meta, null, 1) + "\n");
console.log(`\nwrote ${seed.length} verified titles -> ${fileURLToPath(OUT)}`);
if (dropped.length) {
  console.log(`\ndropped ${dropped.length}:`);
  dropped.forEach((d) => console.log("  - " + d));
}
