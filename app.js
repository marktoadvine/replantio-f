import {
  IUCN_LABEL, THREATENED, EFFORT, surveyEffort, effortIsConclusive,
  seasonality, screenSpecies, riskTier, rankSpecies, disclosureSummary,
  TIER, isStrict,
} from "./fauna.js";
import { surveyPolygon, enrichSpecies, monthHistogram, regionalPool } from "./gbif.js";
import { fetchProtectedAreas } from "./protected.js";

const $ = s => document.querySelector(s);
const fmt = (x, d = 0) => x.toLocaleString("en", { maximumFractionDigits: d });
const fmtHa = h => h >= 10 ? fmt(h) + " ha" : h >= 0.1 ? fmt(h, 1) + " ha" : fmt(h * 10000) + " m²";
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// product analytics: named actions only, no exact coordinates ever
const track = (name, data) => { try { window.va?.("event", { name, data }); } catch { } };

// ---------- map ----------
const map = L.map("map", { zoomControl: true, worldCopyJump: true, attributionControl: false }).setView([-15, -52], 4);
map.zoomControl.setPosition("bottomleft");
L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
  maxZoom: 20, maxNativeZoom: 19,
  attribution: "Imagery &copy; Esri, Vantor, Earthstar Geographics",
}).addTo(map);
L.tileLayer("https://basemaps.cartocdn.com/dark_only_labels/{z}/{x}/{y}{r}.png", {
  maxZoom: 20, attribution: "&copy; OpenStreetMap contributors &copy; CARTO",
}).addTo(map);

// ---------- geocoding search ----------
const geoInput = $("#geo-input"), geoResults = $("#geo-results");
let geoTimer = null;
geoInput?.addEventListener("input", () => {
  clearTimeout(geoTimer);
  const q = geoInput.value.trim();
  if (q.length < 2) { geoResults.hidden = true; return; }
  geoTimer = setTimeout(() => searchPlaces(q), 220);
});
geoInput?.addEventListener("keydown", e => { if (e.key === "Escape") geoResults.hidden = true; });
document.addEventListener("click", e => {
  if (!e.target.closest(".search")) geoResults.hidden = true;
});

async function searchPlaces(q) {
  try {
    const j = await (await fetch(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=en`)).json();
    const hits = j.results ?? [];
    if (!hits.length) { geoResults.hidden = true; return; }
    geoResults.innerHTML = hits.map((h, i) => `
      <li data-i="${i}">
        <span>${esc(h.name)}</span>
        <span class="gr-adm">${esc([h.admin1, h.country].filter(Boolean).join(", "))}</span>
      </li>`).join("");
    geoResults.hidden = false;
    geoResults.querySelectorAll("li").forEach(li => {
      li.onclick = () => { pickPlace(hits[+li.dataset.i]); geoResults.hidden = true; };
    });
  } catch { geoResults.hidden = true; }
}
function pickPlace(h) {
  map.setView([h.latitude, h.longitude], 13);
  geoInput.value = h.name;
}

// ---------- draw an area ----------
const drawBtn = $("#draw-btn"), hint = $("#hint");
const SHAPE_STYLE = { color: "#63c987", weight: 1.5, fillOpacity: 0.08, dashArray: "5 4" };
const INACTIVE_STYLE = { color: "#93a096", weight: 1, fillOpacity: 0.03, dashArray: "3 5" };
const PA_STYLE = { color: "#d7a463", weight: 1.2, fillOpacity: 0.07, dashArray: "2 4" };

let armed = false, verts = [], draft = null, shape = null;
const shapes = [];
drawBtn.addEventListener("click", () => armed ? cancelDraw() : arm());
function arm() {
  armed = true; verts = [];
  drawBtn.classList.add("armed");
  hint.hidden = false;
  map.doubleClickZoom.disable();
  map.getContainer().style.cursor = "crosshair";
  removeEditHandles();
}
function disarm() {
  armed = false; verts = [];
  drawBtn.classList.remove("armed");
  hint.hidden = true;
  map.doubleClickZoom.enable();
  map.getContainer().style.cursor = "";
  draft?.remove(); draft = null;
  addEditHandles(shape);
}
function cancelDraw() { disarm(); }
document.addEventListener("keydown", e => { if (e.key === "Escape" && armed) cancelDraw(); });

function deleteActiveArea() {
  if (!shape) return;
  removeEditHandles();
  clearProtectedLayer();
  map.removeLayer(shape);
  shapes.splice(shapes.indexOf(shape), 1);
  shape = null;
  panel.hidden = true;
  document.body.classList.remove("panel-open");
  history.replaceState(null, "", location.pathname);
  saveAreas();
}
document.addEventListener("keydown", e => {
  if (e.key !== "Delete" && e.key !== "Backspace") return;
  if (!shape || armed) return;
  if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName ?? "")) return;
  deleteActiveArea();
});

function redrawDraft(cursor) {
  draft?.remove();
  const pts = cursor ? [...verts, cursor] : verts;
  draft = L.layerGroup([
    pts.length >= 2 ? L.polygon(pts, { ...SHAPE_STYLE, weight: 1.2 }) : null,
    ...verts.map((v, i) => L.circleMarker(v, {
      radius: i === 0 ? 6 : 4, color: "#63c987", weight: 1.5,
      fillColor: i === 0 ? "#63c987" : "#0a0d0b", fillOpacity: 1,
    })),
  ].filter(Boolean)).addTo(map);
}
function nearFirst(latlng) {
  if (!verts.length) return false;
  return map.latLngToContainerPoint(latlng).distanceTo(map.latLngToContainerPoint(verts[0])) < 12;
}
map.on("click", e => {
  if (!armed) return;
  if (verts.length >= 3 && nearFirst(e.latlng)) return finishDraw();
  verts.push(e.latlng);
  redrawDraft();
});
map.on("mousemove", e => { if (armed && verts.length) redrawDraft(e.latlng); });
map.on("dblclick", e => { if (!armed) return; e.originalEvent?.preventDefault(); finishDraw(); });
map.on("contextmenu", () => { if (armed) finishDraw(); });

function finishDraw() {
  const pts = verts.filter((v, i) => !i || Math.abs(v.lat - verts[i - 1].lat) + Math.abs(v.lng - verts[i - 1].lng) > 1e-6);
  disarm();
  if (!pts.length) return;
  let poly;
  if (pts.length === 1) {          // single click: ~1 km plot around it
    const [la, ln] = [pts[0].lat, pts[0].lng];
    const dx = 0.0045 / Math.max(0.1, Math.cos(la * Math.PI / 180));
    poly = [[la - 0.0045, ln - dx], [la - 0.0045, ln + dx], [la + 0.0045, ln + dx], [la + 0.0045, ln - dx]].map(p => L.latLng(...p));
  } else if (pts.length === 2) {   // two clicks: rectangle between corners
    const b = L.latLngBounds(pts);
    poly = [b.getSouthWest(), b.getSouthEast(), b.getNorthEast(), b.getNorthWest()];
  } else {
    poly = pts;
  }
  setShape(poly);
  analyze(poly);
}

function setShape(pts) {
  const poly = L.polygon(pts, SHAPE_STYLE).addTo(map);
  poly._pts = pts;
  poly.on("click", () => {
    if (armed) return;
    if (poly === shape) {
      if ($("#panel").hidden) analyze(poly._pts);
      return;
    }
    setActive(poly);
    analyze(poly._pts);
  });
  shapes.push(poly);
  setActive(poly);
  saveAreas();
  track("area_set", { n: shapes.length, verts: pts.length });
}

function saveAreas() {
  try {
    localStorage.setItem("areas", JSON.stringify(
      shapes.map(s => s._pts.map(p => [+p.lat.toFixed(5), +p.lng.toFixed(5)]))));
  } catch { /* storage full or blocked: areas just will not persist */ }
}
function restoreAreas() {
  try {
    const saved = JSON.parse(localStorage.getItem("areas") ?? "[]");
    for (const pts of saved) {
      if (Array.isArray(pts) && pts.length >= 3) setShape(pts.map(([la, ln]) => L.latLng(la, ln)));
    }
    if (shapes.length && !location.hash) map.fitBounds(L.latLngBounds(shapes.flatMap(s => s._pts)).pad(0.3));
  } catch { }
}
function setActive(poly) {
  shape = poly;
  for (const s of shapes) s.setStyle(s === poly ? SHAPE_STYLE : INACTIVE_STYLE);
  addEditHandles(poly);
}

let editHandles = [];
function addEditHandles(poly) {
  removeEditHandles();
  if (!poly) return;
  poly._pts.forEach((pt, i) => {
    const mk = L.marker(pt, { draggable: true, icon: L.divIcon({ className: "vhandle", iconSize: [12, 12] }) }).addTo(map);
    mk.on("drag", () => { poly._pts[i] = mk.getLatLng(); poly.setLatLngs(poly._pts); });
    mk.on("dragend", () => {
      poly._analysis = null; // geometry changed: cached analysis is stale
      saveAreas();
      analyze(poly._pts);
    });
    editHandles.push(mk);
  });
}
function removeEditHandles() { editHandles.forEach(h => h.remove()); editHandles = []; }

// ---------- geometry ----------
// planar shoelace at the area's scale: fine for study areas up to ~100 km
function polyXY(pts) {
  const rad = Math.PI / 180, R = 6371000;
  const lat0 = pts.reduce((a, p) => a + p.lat, 0) / pts.length * rad;
  const lng0 = pts[0].lng;
  return pts.map(p => {
    const lng = p.lng - 360 * Math.round((p.lng - lng0) / 360); // antimeridian unwrap
    return [R * lng * rad * Math.cos(lat0), R * p.lat * rad];
  });
}
const normLng = l => ((l % 360) + 540) % 360 - 180;
function polyAreaHa(pts) {
  const xy = polyXY(pts);
  let s = 0;
  for (let i = 0; i < xy.length; i++) {
    const [x1, y1] = xy[i], [x2, y2] = xy[(i + 1) % xy.length];
    s += x1 * y2 - x2 * y1;
  }
  return Math.abs(s) / 2 / 10000;
}
function polyCentroid(pts) {
  const xy = polyXY(pts);
  let s = 0, cx = 0, cy = 0;
  for (let i = 0; i < xy.length; i++) {
    const [x1, y1] = xy[i], [x2, y2] = xy[(i + 1) % xy.length];
    const f = x1 * y2 - x2 * y1;
    s += f; cx += (x1 + x2) * f; cy += (y1 + y2) * f;
  }
  if (Math.abs(s) < 1e-9) return L.latLng(
    pts.reduce((a, p) => a + p.lat, 0) / pts.length,
    normLng(pts.reduce((a, p) => a + p.lng, 0) / pts.length));
  const rad = Math.PI / 180, R = 6371000;
  const lat0 = pts.reduce((a, p) => a + p.lat, 0) / pts.length * rad;
  return L.latLng((cy / (3 * s)) / R / rad, normLng((cx / (3 * s)) / R / Math.cos(lat0) / rad));
}

// ---------- context fetchers ----------
async function fetchPlace(c, signal) {
  try {
    const j = await (await fetch(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${c.lat}&longitude=${c.lng}&localityLanguage=en`, { signal })).json();
    return {
      label: [j.city || j.locality, j.principalSubdivision, j.countryName].filter(Boolean).join(", ") || null,
      cc: j.countryCode || null,
    };
  } catch { return null; }
}

// Climate is context, not a score. There is no published climate envelope for
// animals to run this against, so the panel reports the shift and says so,
// rather than inventing a fauna suitability number from temperature.
async function fetchClimateShift(c, signal) {
  const daily = "daily=temperature_2m_mean,precipitation_sum";
  const mean = j => {
    const t = (j.daily?.temperature_2m_mean ?? []).filter(v => v != null);
    const p = (j.daily?.precipitation_sum ?? []).filter(v => v != null);
    if (!t.length) return null;
    const years = new Set((j.daily.time ?? []).map(d => d.slice(0, 4))).size || 1;
    return { temp: t.reduce((a, b) => a + b, 0) / t.length, precip: p.reduce((a, b) => a + b, 0) / years };
  };
  try {
    const [nowJ, futJ] = await Promise.all([
      fetch(`https://archive-api.open-meteo.com/v1/archive?latitude=${c.lat.toFixed(4)}&longitude=${c.lng.toFixed(4)}&start_date=2015-01-01&end_date=2024-12-31&${daily}&timezone=auto`, { signal }).then(r => r.json()),
      fetch(`https://climate-api.open-meteo.com/v1/climate?latitude=${c.lat.toFixed(4)}&longitude=${c.lng.toFixed(4)}&start_date=2040-01-01&end_date=2049-12-31&models=MRI_AGCM3_2_S&${daily}`, { signal }).then(r => r.json()),
    ]);
    const now = mean(nowJ), fut = mean(futJ);
    if (!now || !fut) return null;
    return { now, fut, dTemp: fut.temp - now.temp, dPrecipPct: now.precip ? (fut.precip - now.precip) / now.precip * 100 : null };
  } catch { return null; }
}

// ---------- analysis ----------
const panel = $("#panel"), content = $("#panel-content");
let abortCtl = null, current = null;
let protectedLayer = null;

function clearProtectedLayer() {
  protectedLayer?.remove();
  protectedLayer = null;
}

function drawProtectedAreas(areas) {
  clearProtectedLayer();
  const rings = areas.filter(a => a.ring?.length >= 3);
  if (!rings.length) return;
  protectedLayer = L.layerGroup(rings.map(a => {
    const p = L.polygon(a.ring.map(r => [r.lat, r.lng]), PA_STYLE);
    p.bindTooltip(`${esc(a.name)}${a.protectClass ? ` &middot; IUCN ${esc(a.protectClass)}` : ""}`, { sticky: true });
    return p;
  })).addTo(map);
}

async function analyze(pts) {
  abortCtl?.abort();
  const ctl = abortCtl = new AbortController();
  const c = polyCentroid(pts);
  const ha = polyAreaHa(pts);
  location.hash = `p=${pts.map(p => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`).join(";")}`;

  if (shape && shape._pts === pts && shape._analysis) {
    current = shape._analysis;
    drawProtectedAreas(current.protectedAreas);
    renderResults();
    return;
  }

  openPanel(`
    <div class="p-head">
      <div class="loc-title">Screening area</div>
      <div class="loc-geo">${c.lat.toFixed(4)}, ${c.lng.toFixed(4)}<span class="sep">&middot;</span>${fmtHa(ha)}</div>
      <button class="panel-close" data-close title="Close">&times;</button>
    </div>
    <div class="p-body">
      <div class="loading">
        <div class="load-step active" id="ls-occ"><span class="dot"></span><span class="lt">Occurrence records &middot; GBIF, birds and mammals</span></div>
        <div class="load-step" id="ls-tax"><span class="dot"></span><span class="lt">Red List status &middot; IUCN categories via GBIF</span></div>
        <div class="load-step" id="ls-pa"><span class="dot"></span><span class="lt">Protected areas &middot; OpenStreetMap</span></div>
        <div class="load-step" id="ls-screen"><span class="dot"></span><span class="lt">Critical habitat screening &middot; IFC PS6</span></div>
        <div class="load-elapsed"><span class="mono" id="load-elapsed">0.0s</span></div>
      </div>
    </div>`);

  const t0 = performance.now();
  const tick = setInterval(() => {
    const el = document.getElementById("load-elapsed");
    if (!el) { clearInterval(tick); return; }
    el.textContent = ((performance.now() - t0) / 1000).toFixed(1) + "s";
  }, 100);

  const placeP = fetchPlace(c, ctl.signal);
  const paP = fetchProtectedAreas(pts, ctl.signal);
  const climP = fetchClimateShift(c, ctl.signal);

  let survey;
  try {
    survey = await surveyPolygon(pts, ctl.signal);
  } catch (e) {
    clearInterval(tick);
    if (ctl.signal.aborted) return;
    return renderError(c, "Could not reach the GBIF occurrence index. It may be busy or rate limited; wait a moment and retry.", e.message, pts);
  }
  step("ls-occ", "ls-tax");

  let enriched = { species: [], capped: false, considered: 0 };
  if (survey.species.length) {
    try {
      enriched = await enrichSpecies(survey.species, { signal: ctl.signal });
    } catch (e) {
      if (ctl.signal.aborted) return;
      // partial taxonomy is still worth showing; the panel flags the gap
    }
  }
  step("ls-tax", "ls-pa");

  const [place, pa, climate] = await Promise.all([
    placeP.catch(() => null),
    paP.catch(() => ({ areas: [], ok: false })),
    climP.catch(() => null),
  ]);
  if (ctl.signal.aborted) { clearInterval(tick); return; }
  step("ls-pa", "ls-screen");

  // Seasonality only for the species that could actually move the verdict:
  // one extra GBIF call each, and a Least Concern pigeon's migration pattern
  // changes no decision.
  const concernFirst = rankSpecies(enriched.species.map(s => ({
    ...s, weight: screenSpecies(s).weight ?? -1,
  })));
  const seasonTargets = concernFirst.filter(s => THREATENED.has(s.redlist) || s.redlist === "NT").slice(0, 12);
  await Promise.all(seasonTargets.map(async s => {
    const hist = await monthHistogram(s.key, survey.wkt, ctl.signal).catch(() => null);
    if (hist) s.seasonality = seasonality(hist);
  }));
  if (ctl.signal.aborted) { clearInterval(tick); return; }

  const effort = surveyEffort({
    records: survey.total,
    species: enriched.species.length,
    years: survey.years?.span ?? 0,
  });

  const screened = rankSpecies(concernFirst.map(s => ({ ...s, ...screenSpecies(s) })));
  const tier = riskTier({ screened, protectedAreas: pa.areas, effort });
  const summary = disclosureSummary({ screened, protectedAreas: pa.areas, effort, areaHa: ha });

  clearInterval(tick);
  current = {
    pts, center: c, ha, place, survey, screened, effort, tier, summary, climate,
    protectedAreas: pa.areas, protectedOk: pa.ok,
    capped: enriched.capped, considered: enriched.considered,
    shown: 15, regional: null, regionalState: "idle",
  };
  if (shape && shape._pts === pts) shape._analysis = current;
  drawProtectedAreas(pa.areas);
  track("screening", {
    cc: place?.cc ?? undefined,
    ha: Math.round(ha * 10) / 10,
    tier: tier.tier,
    threatened: summary.threatenedRecorded,
  });
  renderResults();
}

function renderError(c, msg, detail, pts) {
  content.innerHTML = `
    <div class="p-head">
      <div class="loc-title">Screening failed</div>
      <div class="loc-geo">${c.lat.toFixed(4)}, ${c.lng.toFixed(4)}</div>
      <button class="panel-close" data-close title="Close">&times;</button>
    </div>
    <div class="p-body">
      <div class="error-box" style="margin-top:var(--s5)">${esc(msg)}<span class="mono">${esc(detail ?? "")}</span></div>
      <div class="retry-row"><button id="retry" class="chip">Retry</button></div>
    </div>`;
  $("#retry").onclick = () => analyze(pts);
}

function step(doneId, nextId) {
  document.getElementById(doneId)?.classList.replace("active", "done");
  document.getElementById(nextId)?.classList.add("active");
}

function openPanel(html) {
  content.innerHTML = html;
  panel.hidden = false;
  document.body.classList.add("panel-open");
}
panel.addEventListener("click", e => {
  if (e.target.closest("[data-del]")) { deleteActiveArea(); return; }
  if (e.target.closest("[data-close]")) {
    panel.hidden = true;
    document.body.classList.remove("panel-open");
    history.replaceState(null, "", location.pathname);
  }
});

// ---------- rendering ----------
const TIER_COPY = {
  [TIER.CRITICAL]: { label: "Critical", blurb: "Screening indicates potential critical habitat. A qualified biodiversity assessment is required before any land-use change." },
  [TIER.HIGH]: { label: "High", blurb: "Threatened species or strict protection present. Expect a full impact assessment and mitigation planning." },
  [TIER.MODERATE]: { label: "Moderate", blurb: "Species of conservation concern or protected land nearby. Site-level survey recommended." },
  [TIER.LOW]: { label: "Low", blurb: "No threatened species recorded and no protected area nearby, at the evidence available." },
  [TIER.UNKNOWN]: { label: "No data", blurb: "The screening found no occurrence records here. This is an absence of evidence, not evidence of absence." },
};

const EFFORT_COPY = {
  [EFFORT.NONE]: "No occurrence records at all in this polygon.",
  [EFFORT.SPARSE]: "Very few records here. Species not listed may simply never have been recorded.",
  [EFFORT.FAIR]: "Moderate record density. Rare and cryptic species are likely under-represented.",
  [EFFORT.GOOD]: "Well surveyed relative to most land, though occurrence data always under-reports nocturnal and cryptic species.",
};

const catChip = cat => `<span class="rl rl-${esc(cat)}" title="${esc(IUCN_LABEL[cat] ?? cat)}">${esc(cat)}</span>`;

function disc(id, label, inner, open = false) {
  return `
    <div class="disc-wrap">
      <button class="disc${open ? " open" : ""}" data-disc="${id}"><span class="car"></span>${esc(label)}</button>
      <div class="disc-body" id="disc-${id}"${open ? "" : " hidden"}>${inner}</div>
    </div>`;
}

function speciesRow(s) {
  const name = s.common ? `${esc(s.common)}` : `<i>${esc(s.sci)}</i>`;
  const sub = s.common ? `<i>${esc(s.sci)}</i>` : esc([s.order, s.family].filter(Boolean).join(" &middot; "));
  const trig = s.triggers.map(t => `<span class="trig">PS6 C${t.c}</span>`).join("");
  const seas = s.seasonality && s.seasonality.share >= 0.7
    ? `<span class="seas" title="${Math.round(s.seasonality.share * 100)}% of local records in a 3-month window">peaks ${MONTHS[s.seasonality.peakMonth]}</span>` : "";
  return `
    <li class="sp-row${THREATENED.has(s.cat) ? " sp-threat" : ""}">
      <div class="sp-main">
        <div class="sp-name">${name} ${catChip(s.cat)}</div>
        <div class="sp-sub">${sub}</div>
        ${s.triggers.length || seas ? `<div class="sp-flags">${trig}${seas}</div>` : ""}
      </div>
      <div class="sp-rec mono" title="occurrence records inside the study area">${fmt(s.records)}</div>
    </li>`;
}

function triggersMarkup() {
  const withTrig = current.screened.filter(s => s.triggers.length);
  if (!withTrig.length) {
    return `<p class="note">No critical-habitat criteria triggered by the recorded species. Criteria 4 and 5 (threatened ecosystems, evolutionary processes) are not screenable from occurrence data and remain unassessed.</p>`;
  }
  return `
    <ul class="trig-list">
      ${withTrig.flatMap(s => s.triggers.map(t => `
        <li>
          <div class="tl-head"><span class="tl-c">Criterion ${t.c}</span> ${esc(t.label)}</div>
          <div class="tl-sp">${s.common ? `${esc(s.common)} &middot; ` : ""}<i>${esc(s.sci)}</i> ${catChip(s.cat)}</div>
          <div class="tl-det">${esc(t.detail)}</div>
        </li>`)).join("")}
    </ul>
    <p class="note">These are candidate triggers for assessment, not critical-habitat determinations. PS6 thresholds are stated in population terms that occurrence records cannot measure.</p>`;
}

function protectedMarkup() {
  if (!current.protectedOk) {
    return `<div class="warn-box">The protected-area lookup failed, so this section is unknown rather than empty. Retry before treating the area as unprotected.</div>`;
  }
  if (!current.protectedAreas.length) {
    return `<p class="note">No protected area found within 5 km in OpenStreetMap. Coverage is uneven outside Europe and North America, so verify against the national register before relying on this.</p>`;
  }
  return `
    <ul class="pa-list">
      ${current.protectedAreas.slice(0, 12).map(a => `
        <li>
          <div class="pa-name">${esc(a.name)}${isStrict(a) ? `<span class="pa-strict">IUCN ${esc(a.protectClass)}</span>` : ""}</div>
          <div class="pa-sub">
            ${a.overlaps ? `<span class="pa-over">overlaps study area</span>` : `${fmt(a.distanceKm, 1)} km away`}
            ${a.title ? ` &middot; ${esc(a.title)}` : ""}
            ${a.geometrySource === "center" ? ` &middot; <span class="pa-approx">centre point only</span>` : ""}
          </div>
        </li>`).join("")}
    </ul>`;
}

function summaryMarkup() {
  const s = current.summary;
  const cells = [
    ["Species recorded", fmt(s.speciesRecorded)],
    ["Threatened (CR/EN/VU)", fmt(s.threatenedRecorded)],
    ["Critical habitat candidates", fmt(s.criticalHabitatCandidates)],
    ["Protected areas overlapping", fmt(s.protectedAreasOverlapping)],
    ["Protected areas within 5 km", fmt(s.protectedAreasWithin5km)],
    ["Study area", fmtHa(s.areaHa)],
  ];
  return `
    <div class="kpi-grid">
      ${cells.map(([k, v]) => `<div class="kpi"><div class="kpi-v mono">${v}</div><div class="kpi-k">${k}</div></div>`).join("")}
    </div>
    <p class="note">Counts describe species <em>recorded</em> in this polygon, not a census. Aligns with TNFD LEAP locate/evaluate and CSRD ESRS E4 site-level disclosure, and is a screening input to those processes rather than a substitute.</p>`;
}

function climateMarkup() {
  const cl = current.climate;
  if (!cl) return "";
  const dT = cl.dTemp, dP = cl.dPrecipPct;
  return `
    <div class="clim-row">
      <div class="clim"><span class="mono clim-v">${dT >= 0 ? "+" : ""}${fmt(dT, 1)} &deg;C</span><span class="clim-k">mean temperature, 2040s vs today</span></div>
      ${dP == null ? "" : `<div class="clim"><span class="mono clim-v">${dP >= 0 ? "+" : ""}${fmt(dP, 0)}%</span><span class="clim-k">annual precipitation</span></div>`}
    </div>
    <p class="note">Open-Meteo CMIP6 (MRI-AGCM3-2-S), 2040&ndash;2049 against the 2015&ndash;2024 record. Shown as context only: this tool does not re-score fauna against future climate, because no published climate-envelope model for animals exists to do it defensibly.</p>`;
}

function regionalMarkup() {
  if (current.regionalState === "idle") {
    return `<button class="chip" id="load-regional">Look up species recorded nearby</button>
      <p class="note">Species recorded within ~25 km but not inside the plot: what a land-use change could affect beyond the fence line, and what could return if habitat here recovered.</p>`;
  }
  if (current.regionalState === "loading") return `<p class="note">Loading regional records&hellip;</p>`;
  if (current.regionalState === "error") return `<p class="note">The regional lookup failed. Try again in a moment.</p>`;
  const list = current.regional ?? [];
  if (!list.length) return `<p class="note">No additional species recorded nearby.</p>`;
  const threat = list.filter(s => THREATENED.has(s.redlist) || s.redlist === "NT");
  return `
    <ul class="sp-list">${(threat.length ? threat : list).slice(0, 12).map(s => `
      <li class="sp-row">
        <div class="sp-main">
          <div class="sp-name">${s.common ? esc(s.common) : `<i>${esc(s.sci)}</i>`} ${catChip(s.redlist)}</div>
          <div class="sp-sub">${s.common ? `<i>${esc(s.sci)}</i>` : esc(s.family ?? "")}</div>
        </div>
        <div class="sp-rec mono">${fmt(s.records)}</div>
      </li>`).join("")}</ul>
    ${threat.length ? `<p class="note">Showing the ${threat.length} species of conservation concern from ${list.length} recorded nearby but not in the plot.</p>` : ""}`;
}

function renderResults() {
  const cur = current;
  const t = TIER_COPY[cur.tier.tier];
  const shown = cur.screened.slice(0, cur.shown);
  const inconclusive = !effortIsConclusive(cur.effort);

  content.innerHTML = `
    <div class="p-head">
      <div class="loc-title">${esc(cur.place?.label ?? "Study area")}</div>
      <div class="loc-geo">${cur.center.lat.toFixed(4)}, ${cur.center.lng.toFixed(4)}<span class="sep">&middot;</span>${fmtHa(cur.ha)}</div>
      <button class="panel-close" data-close title="Close">&times;</button>
    </div>
    <div class="p-body">
      <div class="tier tier-${cur.tier.tier}">
        <div class="tier-lab">Biodiversity risk</div>
        <div class="tier-v">${t.label}</div>
        <div class="tier-why">${esc(cur.tier.reason)}</div>
        <div class="tier-blurb">${esc(t.blurb)}</div>
      </div>

      ${inconclusive ? `<div class="warn-box"><strong>Survey effort: ${cur.effort}.</strong> ${EFFORT_COPY[cur.effort]}</div>` : ""}

      ${disc("summary", "Disclosure summary", summaryMarkup(), true)}
      ${disc("triggers", "Critical habitat screening (IFC PS6)", triggersMarkup(), true)}
      ${disc("species", `Species recorded (${fmt(cur.screened.length)})`, `
        <ul class="sp-list">${shown.map(speciesRow).join("")}</ul>
        ${cur.screened.length > cur.shown ? `<button class="chip more" id="more-sp">Show more</button>` : ""}
        ${cur.capped ? `<p class="note">${fmt(cur.considered)} species were recorded here; the ${fmt(cur.screened.length)} shown are those the taxonomy lookup resolved. The tail is dominated by common species.</p>` : ""}
        <p class="note">Record counts are observation records inside the polygon, an index of detection rather than abundance.</p>`, true)}
      ${disc("protected", "Protected areas", protectedMarkup())}
      ${disc("regional", "Recorded nearby", regionalMarkup())}
      ${cur.climate ? disc("climate", "Climate trajectory", climateMarkup()) : ""}

      <div class="export-row">
        <button class="chip" id="exp-csv">Export CSV</button>
        <button class="chip" id="exp-json">Export JSON</button>
        <button class="chip danger" data-del>Delete area</button>
      </div>

      <div class="src">
        Occurrences and Red List categories via <a href="https://www.gbif.org/" target="_blank" rel="noopener">GBIF</a> &middot;
        categories from the <a href="https://www.iucnredlist.org/" target="_blank" rel="noopener">IUCN Red List</a> &middot;
        protected areas from <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> &middot;
        climate from <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo</a> &middot;
        screening criteria from IFC Performance Standard 6.
        ${cur.survey.years ? `Records span ${cur.survey.years.min}&ndash;${cur.survey.years.max}.` : ""}
      </div>
      <div class="panel-fade"></div>
    </div>`;

  content.querySelectorAll("[data-disc]").forEach(b => {
    b.onclick = () => {
      const body = document.getElementById(`disc-${b.dataset.disc}`);
      b.classList.toggle("open");
      body.hidden = !b.classList.contains("open");
    };
  });
  const more = $("#more-sp");
  if (more) more.onclick = () => { cur.shown += 25; renderResults(); };
  const reg = $("#load-regional");
  if (reg) reg.onclick = loadRegional;
  $("#exp-csv").onclick = () => exportCsv();
  $("#exp-json").onclick = () => exportJson();
}

async function loadRegional() {
  current.regionalState = "loading";
  renderResults();
  try {
    const inside = new Set(current.screened.map(s => s.key));
    const pool = await regionalPool(current.pts, inside, abortCtl?.signal);
    const enriched = await enrichSpecies(pool.species, { cap: 60, signal: abortCtl?.signal });
    current.regional = rankSpecies(enriched.species.map(s => ({ ...s, ...screenSpecies(s) })));
    current.regionalState = "done";
  } catch {
    current.regionalState = "error";
  }
  renderResults();
}

// ---------- export ----------
function download(name, mime, text) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement("a");
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  track("export", { fmt: mime.includes("json") ? "json" : "csv" });
}

function exportCsv() {
  const rows = [
    ["scientific_name", "common_name", "class", "order", "family", "iucn_category", "records_in_area", "ps6_criteria", "seasonal_peak_month"],
    ...current.screened.map(s => [
      s.sci, s.common ?? "", s.class ?? "", s.order ?? "", s.family ?? "", s.cat, s.records,
      s.triggers.map(t => `C${t.c}`).join(" "),
      s.seasonality && s.seasonality.share >= 0.7 ? MONTHS[s.seasonality.peakMonth] : "",
    ]),
  ];
  const csv = rows.map(r => r.map(v => {
    const t = String(v ?? "");
    return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  }).join(",")).join("\n");
  download(`fauna-screening-${current.center.lat.toFixed(3)}_${current.center.lng.toFixed(3)}.csv`, "text/csv", csv);
}

function exportJson() {
  const out = {
    generated: new Date().toISOString(),
    study_area: {
      centroid: { lat: +current.center.lat.toFixed(5), lng: +current.center.lng.toFixed(5) },
      area_ha: +current.ha.toFixed(2),
      polygon: current.pts.map(p => [+p.lat.toFixed(5), +p.lng.toFixed(5)]),
      place: current.place?.label ?? null,
      country: current.place?.cc ?? null,
    },
    risk: { tier: current.tier.tier, reason: current.tier.reason },
    survey_effort: { level: current.effort, total_records: current.survey.total, years: current.survey.years },
    summary: current.summary,
    protected_areas: current.protectedAreas.map(a => ({
      name: a.name, iucn_class: a.protectClass, overlaps: a.overlaps, distance_km: a.distanceKm,
      geometry_source: a.geometrySource,
    })),
    species: current.screened.map(s => ({
      scientific_name: s.sci, common_name: s.common ?? null, class: s.class,
      order: s.order, family: s.family, iucn_category: s.cat,
      records_in_area: s.records,
      ps6_triggers: s.triggers, unresolved: s.unknowns,
    })),
    methodology: {
      criteria: "IFC Performance Standard 6, Guidance Note GN6 (2019)",
      note: "Candidate triggers for assessment. Occurrence records cannot measure the population fractions PS6 thresholds are defined in.",
      sources: ["GBIF occurrence API", "IUCN Red List categories via GBIF", "OpenStreetMap protected areas via Overpass", "Open-Meteo ERA5 and CMIP6"],
    },
  };
  download(`fauna-screening-${current.center.lat.toFixed(3)}_${current.center.lng.toFixed(3)}.json`, "application/json", JSON.stringify(out, null, 2));
}

// ---------- boot ----------
function fromHash() {
  const m = location.hash.match(/^#p=(.+)$/);
  if (!m) return null;
  const pts = m[1].split(";").map(s => s.split(",").map(Number))
    .filter(a => a.length === 2 && a.every(Number.isFinite))
    .map(([la, ln]) => L.latLng(la, ln));
  return pts.length >= 3 ? pts : null;
}

restoreAreas();
const hashPts = fromHash();
if (hashPts) {
  const existing = shapes.find(s => s._pts.length === hashPts.length &&
    s._pts.every((p, i) => Math.abs(p.lat - hashPts[i].lat) < 1e-4 && Math.abs(p.lng - hashPts[i].lng) < 1e-4));
  if (existing) setActive(existing); else setShape(hashPts);
  map.fitBounds(L.latLngBounds(hashPts).pad(0.5));
  analyze(shape._pts);
}

$("#about-btn")?.addEventListener("click", () => {
  const el = $("#about");
  el.hidden = !el.hidden;
});
