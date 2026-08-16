// Validation suite for the fauna risk-screening engine.
//
// Run: node test/check.mjs
//
// The plant app asserted its growth chain against published anchors (a 10-year
// eucalyptus at ~28 m). A screening engine has no such physical anchors, so
// what gets asserted instead is that every documented decision rule fires
// exactly when the README says it does -- including the ones whose whole
// purpose is to refuse to answer.

import {
  IUCN_WEIGHT, THREATENED, THRESHOLDS, EFFORT, surveyEffort, effortIsConclusive,
  seasonality, screenSpecies, riskTier, rankSpecies, disclosureSummary,
  TIER, isStrict, SEASONAL_CUT,
} from "../fauna.js";
import { toWkt } from "../gbif.js";
import { pointInRing, ringsOverlap, haversineKm } from "../protected.js";

let pass = 0, fail = 0;
const eq = (got, want, label) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) { pass++; } else { fail++; console.error(`FAIL ${label}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`); }
};
const ok = (cond, label) => eq(!!cond, true, label);
const near = (got, want, tol, label) => {
  const good = Math.abs(got - want) <= tol;
  if (good) { pass++; } else { fail++; console.error(`FAIL ${label}\n  got ${got}, want ${want} +/- ${tol}`); }
};

const sp = (cat, extra = {}) => ({ sci: extra.sci ?? `Testus ${cat}`, records: extra.records ?? 10, redlist: cat, ...extra });
const screen = (cat, extra = {}) => { const s = sp(cat, extra); return { ...s, ...screenSpecies(s) }; };

// ---------- IUCN weighting ----------
ok(IUCN_WEIGHT.CR > IUCN_WEIGHT.EN, "CR outranks EN");
ok(IUCN_WEIGHT.EN > IUCN_WEIGHT.VU, "EN outranks VU");
ok(IUCN_WEIGHT.VU > IUCN_WEIGHT.NT, "VU outranks NT");
ok(IUCN_WEIGHT.NT > IUCN_WEIGHT.LC, "NT outranks LC");
eq(IUCN_WEIGHT.NE, null, "Not Evaluated is no-data, never a score");
ok(IUCN_WEIGHT.DD > IUCN_WEIGHT.LC, "Data Deficient is precautionary, not treated as safe");
ok(IUCN_WEIGHT.DD < IUCN_WEIGHT.VU, "Data Deficient does not outrank a real threat assessment");
eq([...THREATENED].sort(), ["CR", "EN", "EW", "EX", "VU"], "threatened set matches IUCN usage");

// ---------- survey effort ----------
eq(surveyEffort({ records: 0, species: 0, years: 0 }), EFFORT.NONE, "zero records is NONE");
eq(surveyEffort({ records: 10, species: 3, years: 2 }), EFFORT.SPARSE, "10 records is SPARSE");
eq(surveyEffort({ records: 100, species: 12, years: 4 }), EFFORT.FAIR, "100 records is FAIR");
eq(surveyEffort({ records: 5000, species: 120, years: 20 }), EFFORT.GOOD, "well-surveyed is GOOD");
// a big record count carried by a handful of species is not a good survey
eq(surveyEffort({ records: 5000, species: 4, years: 20 }), EFFORT.SPARSE, "few species keeps effort SPARSE despite volume");
eq(surveyEffort({ records: 5000, species: 120, years: 2 }), EFFORT.FAIR, "short year span caps effort at FAIR");
eq(effortIsConclusive(EFFORT.NONE), false, "NONE is never conclusive");
eq(effortIsConclusive(EFFORT.SPARSE), false, "SPARSE is never conclusive");

// ---------- seasonality ----------
// the floor is asserted on both sides: one short is refused, exactly at it is accepted
eq(seasonality([2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1]), null, "19 records is below the noise floor");
ok(seasonality([2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1]) !== null, "20 records clears the noise floor");
const resident = seasonality(Array(12).fill(10));
near(resident.share, 0.25, 0.001, "an evenly recorded resident lands at 3/12");
ok(resident.share < SEASONAL_CUT, "a resident does not trip the seasonal flag");
const migrant = seasonality([0, 0, 0, 0, 40, 50, 45, 0, 0, 0, 0, 0]);
near(migrant.share, 1.0, 0.001, "a strict seasonal visitor approaches 1.0");
ok(migrant.share >= SEASONAL_CUT, "a seasonal visitor trips the flag");
eq(migrant.peakMonth, 5, "peak month is June (index 5)");
// the window wraps the year end, which a naive scan would miss
const austral = seasonality([30, 25, 0, 0, 0, 0, 0, 0, 0, 0, 0, 35]);
near(austral.share, 1.0, 0.001, "the 3-month window wraps December to February");
eq(seasonality([1, 2]), null, "a malformed histogram is no data");

// ---------- per-species screening ----------
const cr = screen("CR");
eq(cr.triggers.map(t => t.c), [1], "CR trips Criterion 1");
eq(screen("EN").triggers.map(t => t.c), [1], "EN trips Criterion 1");
eq(screen("VU").triggers.map(t => t.c), [], "VU alone trips nothing");
eq(screen("LC").triggers.length, 0, "Least Concern trips nothing");

const restricted = screen("VU", { eooKm2: 12000 });
eq(restricted.triggers.map(t => t.c), [2], "a small extent of occurrence trips Criterion 2");
eq(screen("VU", { eooKm2: 800000 }).triggers.map(t => t.c), [], "a wide-ranging species does not trip Criterion 2");
ok(THRESHOLDS.c2_eooKm2Terrestrial === 50000, "the restricted-range threshold is PS6's 50,000 km2");

// missing range data must surface as unknown, never as a silent pass
eq(screen("EN").unknowns.map(u => u.c), [2], "a threatened species with no range data reports C2 unknown");
eq(screen("LC").unknowns.length, 0, "Least Concern does not accumulate unknowns");
eq(screen("VU", { eooKm2: 12000 }).unknowns.length, 0, "known range data produces no unknown");

const seasonal = screen("EN", { seasonality: seasonality([0, 0, 0, 0, 40, 50, 45, 0, 0, 0, 0, 0]) });
eq(seasonal.triggers.map(t => t.c).sort(), [1, 3], "an Endangered seasonal visitor trips C1 and C3");
eq(screen("EN", { seasonality: seasonality(Array(12).fill(10)) }).triggers.map(t => t.c), [1], "a resident Endangered species trips C1 only");

// ---------- risk tier ----------
const tierOf = (screened, protectedAreas = [], effort = EFFORT.GOOD) =>
  riskTier({ screened, protectedAreas, effort }).tier;

eq(tierOf([], [], EFFORT.NONE), TIER.UNKNOWN, "no records is UNKNOWN, never LOW");
eq(tierOf([screen("CR")]), TIER.CRITICAL, "a Critically Endangered species is CRITICAL");
eq(tierOf([screen("EN")]), TIER.HIGH, "an Endangered species alone is HIGH");
eq(tierOf([screen("EN")], [{ overlaps: true, protectClass: "2" }]), TIER.CRITICAL,
  "Endangered plus a protected-area overlap escalates to CRITICAL");
eq(tierOf([screen("LC")], [{ overlaps: true, protectClass: "1a" }]), TIER.HIGH,
  "overlapping a strictly protected area is HIGH on its own");
eq(tierOf([screen("LC")], [{ overlaps: true, protectClass: "6" }]), TIER.MODERATE,
  "overlapping a category VI area is MODERATE, not HIGH");
eq(tierOf([screen("VU"), screen("VU"), screen("VU")]), TIER.HIGH, "three Vulnerable species is HIGH");
eq(tierOf([screen("VU"), screen("VU")]), TIER.MODERATE, "two Vulnerable species is MODERATE");
eq(tierOf([screen("NT")]), TIER.MODERATE, "a Near Threatened species is MODERATE");
eq(tierOf([screen("LC")], [{ overlaps: false, distanceKm: 3, protectClass: "2" }]), TIER.MODERATE,
  "a protected area within 5 km is MODERATE");
eq(tierOf([screen("LC")], [{ overlaps: false, distanceKm: 12, protectClass: "2" }]), TIER.LOW,
  "a protected area 12 km away does not raise the tier");
eq(tierOf([screen("LC"), screen("LC")]), TIER.LOW, "only Least Concern species is LOW");
// Data Deficient is weighted precautionarily but is not itself a threat listing
eq(tierOf([screen("DD")]), TIER.LOW, "Data Deficient alone does not manufacture a threat tier");

// the reason string must always name the rule that fired
ok(riskTier({ screened: [screen("CR")], protectedAreas: [], effort: EFFORT.GOOD }).reason.includes("Critically Endangered"),
  "the CRITICAL verdict names its cause");
ok(riskTier({ screened: [], protectedAreas: [], effort: EFFORT.NONE }).reason.includes("not the same as"),
  "the UNKNOWN verdict refuses to read as clearance");

// ---------- strict protection classes ----------
ok(isStrict({ protectClass: "1a" }), "IUCN 1a is strict");
ok(isStrict({ protectClass: "2" }), "IUCN 2 (national park) is strict");
ok(isStrict({ protectClass: "IV" }), "roman-numeral tagging is accepted");
ok(!isStrict({ protectClass: "5" }), "IUCN 5 is not strict");
ok(!isStrict({ protectClass: "6" }), "IUCN 6 is not strict");
ok(!isStrict({ protectClass: null }), "untagged protection is not assumed strict");

// ---------- ranking ----------
const ranked = rankSpecies([
  { sci: "C", records: 500, weight: IUCN_WEIGHT.LC },
  { sci: "A", records: 2, weight: IUCN_WEIGHT.CR },
  { sci: "B", records: 90, weight: IUCN_WEIGHT.VU },
]);
eq(ranked.map(r => r.sci), ["A", "B", "C"], "concern outranks record count");
const tie = rankSpecies([
  { sci: "low", records: 5, weight: IUCN_WEIGHT.VU },
  { sci: "high", records: 400, weight: IUCN_WEIGHT.VU },
]);
eq(tie.map(r => r.sci), ["high", "low"], "equal concern is broken by record count");

// ---------- disclosure roll-up ----------
const summary = disclosureSummary({
  screened: [screen("CR"), screen("EN"), screen("VU"), screen("LC"), screen("LC")],
  protectedAreas: [
    { overlaps: true, distanceKm: 0, protectClass: "2" },
    { overlaps: false, distanceKm: 2.5, protectClass: "5" },
    { overlaps: false, distanceKm: 40, protectClass: "2" },
  ],
  effort: EFFORT.GOOD,
  areaHa: 120,
});
eq(summary.speciesRecorded, 5, "species count");
eq(summary.threatenedRecorded, 3, "threatened count is CR+EN+VU");
eq(summary.criticalHabitatCandidates, 2, "CR and EN are critical-habitat candidates");
eq(summary.protectedAreasOverlapping, 1, "one overlapping protected area");
eq(summary.protectedAreasWithin5km, 1, "the 40 km area is outside the 5 km band");
eq(summary.conclusive, true, "GOOD effort is conclusive");
eq(summary.byCategory.LC, 2, "category histogram counts duplicates");

// ---------- GBIF WKT ----------
// GBIF reads a clockwise ring as the polygon's complement, which silently
// returns the whole world minus the plot. This is the highest-consequence
// silent failure in the data layer, so it is asserted directly.
const ccw = [{ lat: 0, lng: 0 }, { lat: 0, lng: 1 }, { lat: 1, lng: 1 }, { lat: 1, lng: 0 }];
const cw = [...ccw].reverse();
eq(toWkt(ccw), toWkt(cw), "a clockwise ring is normalised to the same WKT as its counter-clockwise twin");
ok(toWkt(ccw).startsWith("POLYGON(("), "WKT is a POLYGON");
const coords = toWkt(ccw).replace("POLYGON((", "").replace("))", "").split(", ");
eq(coords[0], coords[coords.length - 1], "the ring is explicitly closed");
eq(coords.length, 5, "a 4-vertex ring emits 5 points once closed");
ok(/^-?\d+\.\d+ -?\d+\.\d+$/.test(coords[0]), "coordinates are emitted lng-first");

// ---------- geometry ----------
const square = [{ lat: 0, lng: 0 }, { lat: 0, lng: 1 }, { lat: 1, lng: 1 }, { lat: 1, lng: 0 }];
ok(pointInRing({ lat: 0.5, lng: 0.5 }, square), "a centre point is inside");
ok(!pointInRing({ lat: 1.5, lng: 0.5 }, square), "a point north of the ring is outside");
ok(!pointInRing({ lat: 0.5, lng: -0.5 }, square), "a point west of the ring is outside");
ok(ringsOverlap(square, [{ lat: 0.5, lng: 0.5 }, { lat: 0.5, lng: 1.5 }, { lat: 1.5, lng: 1.5 }, { lat: 1.5, lng: 0.5 }]),
  "partially overlapping rings are detected");
ok(!ringsOverlap(square, [{ lat: 10, lng: 10 }, { lat: 10, lng: 11 }, { lat: 11, lng: 11 }, { lat: 11, lng: 10 }]),
  "distant rings do not overlap");
ok(ringsOverlap(square, [{ lat: 0.2, lng: 0.2 }, { lat: 0.2, lng: 0.8 }, { lat: 0.8, lng: 0.8 }, { lat: 0.8, lng: 0.2 }]),
  "a fully contained ring counts as overlapping");

// one degree of latitude is ~111.2 km everywhere
near(haversineKm({ lat: 0, lng: 0 }, { lat: 1, lng: 0 }), 111.2, 0.5, "one degree of latitude");
// one degree of longitude shrinks with the cosine of latitude
near(haversineKm({ lat: 60, lng: 0 }, { lat: 60, lng: 1 }), 55.6, 0.5, "one degree of longitude at 60N");
near(haversineKm({ lat: 0, lng: 0 }, { lat: 0, lng: 0 }), 0, 1e-9, "zero distance");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
