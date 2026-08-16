// Protected areas near the study area, from OpenStreetMap via Overpass.
//
// Why OSM and not WDPA. The World Database on Protected Areas is the
// authoritative source, but Protected Planet's API needs a token and its terms
// restrict redistribution, which would cost this app its keyless architecture.
// OSM carries the same protected areas as tagged polygons, keyless and
// CORS-open, and the app already spoke Overpass for the plantable-land radar.
//
// The tradeoff is stated rather than hidden: OSM protected-area coverage is
// excellent in Europe and North America, uneven in parts of the tropics, and
// its `protect_class` tagging is incomplete everywhere. A missing protected
// area here is a false negative on the risk screen, so the UI reports the
// source and never presents "no protected areas found" as clearance.
//
// Tags read: boundary=protected_area (with protect_class, protection_title)
// and leisure=nature_reserve. protect_class follows the IUCN management
// category scheme, 1a/1b/2..6, though many objects omit it.

const ENDPOINT = "https://overpass-api.de/api/interpreter";

// 5 km is the adjacency distance the risk model cares about; the query box is
// padded a little beyond it so an area straddling the edge is still seen.
const PAD_DEG = 0.07;

const R_EARTH_M = 6371000;
const rad = d => d * Math.PI / 180;

export function haversineKm(a, b) {
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const s = Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R_EARTH_M * Math.asin(Math.sqrt(s)) / 1000;
}

// Standard ray-casting test. Rings here are small enough that treating
// lat/lng as planar introduces far less error than OSM's own geometry does.
export function pointInRing(pt, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i].lng, yi = ring[i].lat;
    const xj = ring[j].lng, yj = ring[j].lat;
    const hits = (yi > pt.lat) !== (yj > pt.lat) &&
      pt.lng < ((xj - xi) * (pt.lat - yi)) / ((yj - yi) || 1e-12) + xi;
    if (hits) inside = !inside;
  }
  return inside;
}

// Screening-grade overlap: true if either ring contains a vertex of the other.
// This misses the pathological case of two rings crossing with no vertex
// containment, which does not occur at these scales for real protected-area
// boundaries against a hand-drawn plot.
export function ringsOverlap(a, b) {
  return a.some(p => pointInRing(p, b)) || b.some(p => pointInRing(p, a));
}

function minDistanceKm(pts, ring) {
  let best = Infinity;
  for (const p of pts) for (const q of ring) best = Math.min(best, haversineKm(p, q));
  return best;
}

function buildQuery(pts) {
  const lats = pts.map(p => p.lat), lngs = pts.map(p => p.lng);
  // longitude degrees shrink with latitude; pad east-west by the same ground
  // distance the north-south pad represents
  const midLat = (Math.min(...lats) + Math.max(...lats)) / 2;
  const padLng = PAD_DEG / Math.max(0.1, Math.cos(rad(midLat)));
  const bbox = [
    (Math.min(...lats) - PAD_DEG).toFixed(5),
    (Math.min(...lngs) - padLng).toFixed(5),
    (Math.max(...lats) + PAD_DEG).toFixed(5),
    (Math.max(...lngs) + padLng).toFixed(5),
  ].join(",");
  // ways carry full geometry (cheap, and needed for the overlap test);
  // relations are returned as centres only, because a national park relation's
  // full geometry can be megabytes and the screen only needs proximity
  return `[out:json][timeout:30];
(way["boundary"="protected_area"](${bbox});way["leisure"="nature_reserve"](${bbox}););
out tags geom 60;
(relation["boundary"="protected_area"](${bbox});relation["leisure"="nature_reserve"](${bbox}););
out tags center 40;`;
}

function normalize(el, pts) {
  const t = el.tags ?? {};
  const name = t.name ?? t["name:en"] ?? t.protection_title ?? "Unnamed protected area";
  const base = {
    id: `${el.type}/${el.id}`,
    name,
    protectClass: t.protect_class ?? null,
    title: t.protection_title ?? (t.leisure === "nature_reserve" ? "Nature reserve" : null),
    operator: t.operator ?? null,
    geometrySource: null,
    overlaps: false,
    distanceKm: null,
  };
  if (Array.isArray(el.geometry) && el.geometry.length >= 3) {
    const ring = el.geometry.map(g => ({ lat: g.lat, lng: g.lon }));
    return {
      ...base,
      geometrySource: "way",
      ring,
      overlaps: ringsOverlap(pts, ring),
      distanceKm: +minDistanceKm(pts, ring).toFixed(2),
    };
  }
  if (el.center) {
    const c = { lat: el.center.lat, lng: el.center.lon };
    return {
      ...base,
      geometrySource: "center",
      ring: null,
      // a centre point cannot prove overlap; proximity is all we can honestly
      // claim, and the UI labels these as centre-point matches
      overlaps: pointInRing(c, pts),
      distanceKm: +Math.min(...pts.map(p => haversineKm(p, c))).toFixed(2),
    };
  }
  return null;
}

export async function fetchProtectedAreas(pts, signal) {
  try {
    const r = await fetch(ENDPOINT, {
      method: "POST",
      body: "data=" + encodeURIComponent(buildQuery(pts)),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      signal,
    });
    if (!r.ok) throw new Error(`Overpass ${r.status}`);
    const j = await r.json();
    const seen = new Set();
    const areas = (j.elements ?? [])
      .map(el => normalize(el, pts))
      .filter(a => {
        if (!a || seen.has(a.name)) return false; // OSM splits big parks into many ways
        seen.add(a.name);
        return true;
      })
      .sort((a, b) => (b.overlaps - a.overlaps) || (a.distanceKm - b.distanceKm));
    return { areas, ok: true };
  } catch (e) {
    if (e.name === "AbortError") throw e;
    // Overpass rate-limits aggressively. A failed lookup is unknown, never
    // "none found": the risk model must not read an outage as clearance.
    return { areas: [], ok: false };
  }
}
