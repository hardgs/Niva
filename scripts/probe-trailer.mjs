// Probe keyless trailer sources for a title: YouTube results-page scrape vs
// DuckDuckGo HTML. The winner becomes backend/src/lib/trailer.ts.
const targets = [
  { imdbId: "tt0903747", title: "Breaking Bad", year: 2008, kind: "series" },
  { imdbId: "tt0111161", title: "The Shawshank Redemption", year: 1994, kind: "movie" },
  { imdbId: "tt0944947", title: "Game of Thrones", year: 2011, kind: "series" },
];

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function extractFirstVideoId(html) {
  // ytInitialData carries videoRenderer objects; the first is the top organic result.
  const m = /"videoRenderer":\{"videoId":"([\w-]{11})"/.exec(html);
  if (m) return m[1];
  // Fallback: any early videoId in the payload.
  const m2 = /"videoId":"([\w-]{11})"/.exec(html);
  return m2 ? m2[1] : null;
}

async function tryYouTube(q) {
  const url =
    "https://www.youtube.com/results?search_query=" +
    encodeURIComponent(q) +
    "&hl=en&gl=US&sp=EgIQAQ%253D%253D"; // sp: type=Video
  const res = await fetch(url, {
    headers: {
      "user-agent": UA,
      "accept-language": "en-US,en;q=0.9",
      cookie: "CONSENT=YES+cb.20210328-17-p0.en+FX+419; SOCS=CAI",
    },
    signal: AbortSignal.timeout(12000),
  });
  const text = await res.text();
  return { status: res.status, len: text.length, id: extractFirstVideoId(text) };
}

async function tryDDG(q) {
  const url = "https://html.duckduckgo.com/html/?q=" + encodeURIComponent(q + " site:youtube.com");
  const res = await fetch(url, {
    headers: { "user-agent": UA, "accept-language": "en-US,en;q=0.9" },
    signal: AbortSignal.timeout(12000),
  });
  const text = await res.text();
  const m = /youtube\.com\/watch\?v=([\w-]{11})/.exec(text) || /youtu\.be\/([\w-]{11})/.exec(text);
  return { status: res.status, len: text.length, id: m ? m[1] : null };
}

for (const t of targets) {
  const q = `${t.title} ${t.year} official trailer`;
  console.log(`\n== ${t.title} (${t.kind}) — "${q}"`);
  try {
    const yt = await tryYouTube(q);
    console.log("  youtube:", JSON.stringify(yt));
  } catch (e) {
    console.log("  youtube: FAILED", String(e).slice(0, 120));
  }
  try {
    const ddg = await tryDDG(q);
    console.log("  ddg    :", JSON.stringify(ddg));
  } catch (e) {
    console.log("  ddg    : FAILED", String(e).slice(0, 120));
  }
}
