// GBIF data layer: what fauna is actually recorded on this land.
//
// Everything here is keyless and CORS-open, so the app keeps the zero-backend
// architecture it inherited. GBIF is queried live from the browser; nothing is
// vendored, because unlike a plant envelope table an occurrence record set is
// not a fixed reference dataset -- it grows every week.
//
// Endpoints used (GBIF API v1, https://techdocs.gbif.org/en/openapi/):
//   /occurrence/search  faceted by speciesKey and year, filtered to a polygon
//   /species/{key}      canonical name, rank, class
//   /species/{key}/iucnRedListCategory   Red List category, keyless
//   /species/{key}/vernacularNames       common names
//
// Known GBIF behaviours this module handles, so nobody rediscovers them:
//   - `geometry` takes WKT and requires COUNTER-CLOCKWISE winding; a clockwise
//     ring is interpreted as the polygon's complement, which silently returns
//     the whole world minus your plot.
//   - the ring must be explicitly closed (last point == first point).
//   - facet counts are capped by facetLimit and default to 10, which quietly
//     truncates a species list; every facet call here sets it explicitly.
//   - the backbone matches below species rank, so a genus-level or subspecies
//     record can appear; results are gated on rank === "SPECIES".
//   - iucnRedListCategory 404s for unassessed taxa. That is "Not Evaluated",
//     not an error, and must not be logged as a failure.

const API = "https://api.gbif.org/v1";

export const TAXON_KEYS = { Aves: 212, Mammalia: 359 };

// ---------- polygon -> WKT ----------
// Signed area in planar degrees is enough to decide winding; we only need the
// sign, and study areas are far too small for the projection error to flip it.
function isCounterClockwise(pts) {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    s += (b.lng - a.lng) * (b.lat + a.lat);
  }
  return s < 0; // shoelace with this term order: negative == counter-clockwise
}

export function toWkt(pts) {
  let ring = pts.map(p => ({ lat: p.lat, lng: p.lng }));
  if (!isCounterClockwise(ring)) ring = ring.slice().reverse();
  ring = [...ring, ring[0]]; // GBIF requires the ring closed
  return `POLYGON((${ring.map(p => `${p.lng.toFixed(5)} ${p.lat.toFixed(5)}`).join(", ")}))`;
}

// ---------- small concurrency limiter ----------
// GBIF is generous but a 60-species screen fires ~180 requests; unbounded
// parallelism gets a browser rate-limited and helps nobody.
async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const k = i++;
      out[k] = await fn(items[k], k);
    }
  }));
  return out;
}

// ---------- taxon metadata cache ----------
// Names and Red List categories are stable between sessions; occurrence counts
// are not and are never cached.
const memo = new Map();
function cached(key, fn) {
  if (memo.has(key)) return memo.get(key);
  let hit = null;
  try { hit = JSON.parse(localStorage.getItem(key) ?? "null"); } catch { }
  if (hit !== null) { memo.set(key, Promise.resolve(hit)); return memo.get(key); }
  const p = fn().then(v => {
    try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* quota: skip */ }
    return v;
  });
  memo.set(key, p);
  return p;
}

const json = async (url, signal) => {
  const r = await fetch(url, { signal });
  if (!r.ok) throw Object.assign(new Error(`GBIF ${r.status}`), { status: r.status });
  return r.json();
};

// ---------- occurrence search ----------
const baseFilters = [
  "hasCoordinate=true",
  "hasGeospatialIssue=false",
  "occurrenceStatus=PRESENT",
  ...Object.values(TAXON_KEYS).map(k => `taxonKey=${k}`),
].join("&");

// Which species are recorded inside this polygon, with per-species record
// counts and the year span of the record set.
export async function surveyPolygon(pts, signal, { facetLimit = 300 } = {}) {
  const wkt = toWkt(pts);
  const url = `${API}/occurrence/search?limit=0&${baseFilters}` +
    `&geometry=${encodeURIComponent(wkt)}` +
    `&facet=speciesKey&speciesKey.facetLimit=${facetLimit}` +
    `&facet=year&year.facetLimit=200`;
  const j = await json(url, signal);
  const facet = f => j.facets?.find(x => x.field === f)?.counts ?? [];
  const species = facet("SPECIES_KEY")
    .map(c => ({ key: +c.name, records: c.count }))
    .filter(s => Number.isFinite(s.key));
  const years = facet("YEAR").map(c => +c.name).filter(Number.isFinite);
  return {
    wkt,
    total: j.count ?? 0,
    species,
    years: years.length ? { min: Math.min(...years), max: Math.max(...years), span: new Set(years).size } : null,
    truncated: species.length >= facetLimit,
  };
}

// Month histogram for one species inside the polygon, for the seasonality
// signal that stands in for PS6's migratory/congregatory criterion.
export async function monthHistogram(speciesKey, wkt, signal) {
  const url = `${API}/occurrence/search?limit=0&${baseFilters}` +
    `&geometry=${encodeURIComponent(wkt)}&speciesKey=${speciesKey}` +
    `&facet=month&month.facetLimit=12`;
  try {
    const j = await json(url, signal);
    const counts = Array(12).fill(0);
    for (const c of j.facets?.find(x => x.field === "MONTH")?.counts ?? []) {
      const m = +c.name;
      if (m >= 1 && m <= 12) counts[m - 1] = c.count;
    }
    return counts;
  } catch (e) {
    if (e.name === "AbortError") throw e;
    return null; // seasonality is an enhancement; its absence is "no data"
  }
}

// ---------- taxon detail ----------
async function taxon(key, signal) {
  return cached(`gbif:tx:${key}`, async () => {
    const j = await json(`${API}/species/${key}`, signal);
    return {
      sci: j.canonicalName ?? j.scientificName ?? null,
      rank: j.rank ?? null,
      class: j.class ?? null,
      order: j.order ?? null,
      family: j.family ?? null,
    };
  });
}

async function redlist(key, signal) {
  return cached(`gbif:iucn:${key}`, async () => {
    try {
      const j = await json(`${API}/species/${key}/iucnRedListCategory`, signal);
      return j.category ?? j.code ?? "NE";
    } catch (e) {
      if (e.name === "AbortError") throw e;
      if (e.status === 404) return "NE"; // unassessed, not an error
      return null;                        // lookup failed: no data, not "safe"
    }
  });
}

async function vernacular(key, lang, signal) {
  return cached(`gbif:vn:${lang}:${key}`, async () => {
    try {
      const j = await json(`${API}/species/${key}/vernacularNames?limit=60`, signal);
      const want = (j.results ?? []).filter(v => (v.language ?? "").toLowerCase() === lang);
      const pick = want[0] ?? (j.results ?? []).find(v => (v.language ?? "").toLowerCase() === "eng");
      return pick?.vernacularName ?? null;
    } catch (e) {
      if (e.name === "AbortError") throw e;
      return null;
    }
  });
}

// Enrich the faceted species keys into screenable records. Capped: the panel
// ranks by conservation concern, and pulling metadata for a 300-species tail
// of Least Concern passerines costs the user seconds for nothing. The cap is
// reported so the UI can say the list was truncated.
export async function enrichSpecies(list, { lang = "eng", cap = 80, signal } = {}) {
  const head = list.slice(0, cap);
  const out = await pool(head, 6, async s => {
    try {
      const [tx, cat] = await Promise.all([taxon(s.key, signal), redlist(s.key, signal)]);
      if (tx.rank !== "SPECIES") return null; // genus/subspecies matches dropped
      return { ...s, ...tx, redlist: cat ?? "NE", redlistKnown: cat != null };
    } catch (e) {
      if (e.name === "AbortError") throw e;
      return null;
    }
  });
  const kept = out.filter(Boolean);
  // common names only for what will actually be shown, to keep the call count down
  await pool(kept.slice(0, 40), 6, async s => {
    s.common = await vernacular(s.key, lang, signal).catch(() => null);
  });
  return { species: kept, capped: list.length > cap, considered: list.length };
}

// ---------- regional pool ----------
// Species recorded in the surrounding region but not inside the plot. For a
// risk screen these are the species a change of land use could affect beyond
// the fence line, and they double as the recovery answer: what could be here
// again if the habitat came back. Buffer is a plain lat/lng box because the
// question is regional, not metric.
export async function regionalPool(pts, insideKeys, signal, { bufferDeg = 0.25 } = {}) {
  const lats = pts.map(p => p.lat), lngs = pts.map(p => p.lng);
  const box = [
    { lat: Math.min(...lats) - bufferDeg, lng: Math.min(...lngs) - bufferDeg },
    { lat: Math.min(...lats) - bufferDeg, lng: Math.max(...lngs) + bufferDeg },
    { lat: Math.max(...lats) + bufferDeg, lng: Math.max(...lngs) + bufferDeg },
    { lat: Math.max(...lats) + bufferDeg, lng: Math.min(...lngs) - bufferDeg },
  ];
  const r = await surveyPolygon(box, signal, { facetLimit: 300 });
  const seen = new Set(insideKeys);
  return { ...r, species: r.species.filter(s => !seen.has(s.key)) };
}
