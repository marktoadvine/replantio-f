// Fauna biodiversity risk screening engine.
//
// Model: IFC Performance Standard 6 (2012) and its Guidance Note GN6 (2019
// revision) critical-habitat criteria, weighted by IUCN Red List category,
// scored from observed occurrence evidence rather than a climate envelope.
//
// Why not an envelope model. Replantio scored plants with FAO EcoCrop:
// published temperature/rainfall/pH envelopes per species, combined by
// Liebig's law. No equivalent published envelope set exists for animals, and
// animals are not limited by the same axes -- they are limited by habitat
// structure, prey base, patch area and connectivity. So this engine inverts
// the question: instead of asking "which species would tolerate this site",
// it asks "which species are RECORDED at this site, and what does their
// conservation status imply for anyone proposing to change the land".
//
// What this is not. PS6 criteria are quantitative in population terms
// (">=0.5% of the global population", ">=1% of the global population"). Those
// fractions cannot be computed from presence records: GBIF tells you a species
// was seen, never what share of its world population lives here. This engine
// therefore flags CANDIDATE TRIGGERS requiring assessment. It never returns a
// critical-habitat determination, because a screening tool is not entitled to
// one. The published thresholds are carried in THRESHOLDS below so that the
// numbers a user is screening against are visible, not buried.

// ---------- IUCN Red List categories ----------
// Concern weights. CR..LC follow the ordinal extinction-risk ranking of the
// IUCN Red List Categories and Criteria (v3.1). They are decision weights for
// ranking a shortlist, not probabilities of extinction.
//
// DD (Data Deficient) is deliberately weighted like a mid-threat species
// rather than like LC. Precaution is the defensible default: a Data Deficient
// species is one nobody has been able to assess, and treating "unassessed" as
// "safe" is the error that screening exists to prevent. Recent reassessments
// have repeatedly moved DD species into threatened categories.
// NE (Not Evaluated) is not a judgement at all, so it scores null -- "no
// data" -- and stays out of the risk product entirely, the same discipline
// the plant engine applied to missing envelope fields.
export const IUCN_WEIGHT = {
  EX: 1.0,   // Extinct
  EW: 1.0,   // Extinct in the Wild
  CR: 1.0,   // Critically Endangered
  EN: 0.8,   // Endangered
  VU: 0.6,   // Vulnerable
  NT: 0.35,  // Near Threatened
  LC: 0.05,  // Least Concern
  DD: 0.30,  // Data Deficient -- precautionary, see note above
  NE: null,  // Not Evaluated -- no data, excluded from the product
};

export const IUCN_LABEL = {
  EX: "Extinct", EW: "Extinct in the Wild", CR: "Critically Endangered",
  EN: "Endangered", VU: "Vulnerable", NT: "Near Threatened",
  LC: "Least Concern", DD: "Data Deficient", NE: "Not Evaluated",
};

// categories that count as "threatened" in IUCN's own usage
export const THREATENED = new Set(["EX", "EW", "CR", "EN", "VU"]);

// ---------- published thresholds, carried verbatim ----------
// IFC PS6 Guidance Note 6 (2019), paragraphs GN70-GN91. Values are the
// quantitative thresholds a full assessment must test against; this engine
// reports which of them a site plausibly approaches, never that one is met.
export const THRESHOLDS = {
  // GN6 Criterion 1: Critically Endangered / Endangered species
  c1_globalPopPct: 0.5,      // >= 0.5% of the global population, and
  c1_reproductiveUnits: 5,   // >= 5 reproductive units, at the site
  // GN6 Criterion 2: endemic / restricted-range species
  c2_eooKm2Terrestrial: 50000, // restricted range: EOO < 50,000 km2
  c2_globalPopPct: 1.0,        // >= 1% of the global population at the site
  // GN6 Criterion 3: migratory / congregatory species
  c3_globalPopPct: 1.0,        // >= 1% of global population at any lifecycle point
  // GN6 Criterion 4/5 (threatened ecosystems, evolutionary processes) are not
  // screenable from occurrence data; see README "What this tool cannot see".
};

// GBIF backbone taxon keys for the covered classes.
export const CLASSES = { Aves: 212, Mammalia: 359 };

// ---------- survey effort ----------
// The single most important honesty control in the tool. GBIF occurrence
// density reflects where observers went, not where animals are: a roadside
// pasture near a university city out-records a pristine interior forest by an
// order of magnitude. A LOW risk verdict over a data-poor polygon means "no
// records", which is not the same as "no species", and the UI must never let
// those two read alike.
export const EFFORT = {
  NONE: "none",     // zero records: the tool has said nothing about this land
  SPARSE: "sparse", // too few records to treat absence as meaningful
  FAIR: "fair",
  GOOD: "good",
};

export function surveyEffort({ records, species, years }) {
  if (!records) return EFFORT.NONE;
  if (records < 25 || species < 5) return EFFORT.SPARSE;
  if (records < 250 || species < 20 || years < 5) return EFFORT.FAIR;
  return EFFORT.GOOD;
}

// Absence of evidence is only evidence of absence at adequate effort, and even
// then weakly. Everything below FAIR gets the caveat attached to the verdict.
export const effortIsConclusive = e => e === EFFORT.GOOD || e === EFFORT.FAIR;

// ---------- seasonality: a data-derived migratory signal ----------
// PS6 Criterion 3 needs migratory/congregatory status. There is no keyless
// authority for that per species, and asserting it from memory would be the
// kind of unsourced claim this codebase refuses elsewhere. So it is DERIVED:
// a species recorded at a site in a tight seasonal window, while the site is
// observed year round, is behaving like a seasonal visitor there.
//
// Measure: the share of a species' local records falling in its best 3
// consecutive months. A resident species tracks observer effort and lands near
// 3/12 = 0.25; a strict seasonal visitor approaches 1.0. The 0.70 cut is a
// screening heuristic, not a published constant -- it is labelled as such
// wherever it surfaces, and it flags a candidate for assessment, nothing more.
export const SEASONAL_CUT = 0.70;
// Minimum local records before a 3-month share means anything. With a dozen
// observations a single birding trip produces a perfect "migration" signal,
// so the floor sits above the size of one field visit.
export const SEASONAL_MIN_RECORDS = 20;

// monthCounts: 12 numbers, January first.
export function seasonality(monthCounts) {
  if (!Array.isArray(monthCounts) || monthCounts.length !== 12) return null;
  const total = monthCounts.reduce((a, b) => a + b, 0);
  if (total < SEASONAL_MIN_RECORDS) return null; // no data, not "resident"
  let best = 0;
  for (let s = 0; s < 12; s++) {
    let w = 0;
    for (let k = 0; k < 3; k++) w += monthCounts[(s + k) % 12];
    if (w > best) best = w;
  }
  const peak = monthCounts.indexOf(Math.max(...monthCounts));
  return { share: best / total, peakMonth: peak, records: total };
}

// ---------- per-species screening ----------
// Returns the species' concern weight plus the criteria it puts in play.
// `traits` carries fields no keyless API supplies (extent of occurrence for
// the restricted-range test). Absent traits produce an explicit "unknown"
// criterion rather than a silent pass -- the plant engine's rule, kept.
export function screenSpecies(sp) {
  const cat = sp.redlist ?? "NE";
  const weight = IUCN_WEIGHT[cat] ?? null;
  const triggers = [];
  const unknowns = [];

  // Criterion 1 -- CR/EN presence
  if (cat === "CR" || cat === "EN" || cat === "EX" || cat === "EW") {
    triggers.push({
      c: 1,
      label: `${IUCN_LABEL[cat]} species recorded in the study area`,
      detail: `PS6 Criterion 1 tests whether the site holds >=${THRESHOLDS.c1_globalPopPct}% of the global population and >=${THRESHOLDS.c1_reproductiveUnits} reproductive units. Occurrence records cannot measure either; this requires a field assessment.`,
    });
  }

  // Criterion 2 -- restricted range, from extent of occurrence when known
  if (sp.eooKm2 != null) {
    if (sp.eooKm2 < THRESHOLDS.c2_eooKm2Terrestrial) {
      triggers.push({
        c: 2,
        label: "Restricted-range species",
        detail: `Extent of occurrence ~${Math.round(sp.eooKm2).toLocaleString()} km2, below the ${THRESHOLDS.c2_eooKm2Terrestrial.toLocaleString()} km2 restricted-range threshold for terrestrial vertebrates.`,
      });
    }
  } else if (THREATENED.has(cat) || cat === "NT") {
    unknowns.push({ c: 2, label: "Range extent not assessed for this species" });
  }

  // Criterion 3 -- seasonal concentration, derived from local records
  const seas = sp.seasonality ?? null;
  if (seas && seas.share >= SEASONAL_CUT) {
    triggers.push({
      c: 3,
      label: "Seasonally concentrated presence",
      detail: `${Math.round(seas.share * 100)}% of local records fall in a 3-month window, a migratory or congregatory pattern. PS6 Criterion 3 tests for >=${THRESHOLDS.c3_globalPopPct}% of the global population at any lifecycle point.`,
    });
  }

  return { cat, weight, triggers, unknowns };
}

// ---------- protected areas ----------
// IUCN protected-area management categories. I-IV are the strictly protected
// end of the scale (strict reserves, wilderness, national parks, natural
// monuments, habitat/species management areas); V-VI permit more use.
export const STRICT_CLASSES = new Set(["1a", "1b", "Ia", "Ib", "I", "2", "II", "3", "III", "4", "IV"]);

export const isStrict = pa => STRICT_CLASSES.has(String(pa.protectClass ?? "").trim());

// ---------- site risk tier ----------
// Deterministic and inspectable: every tier states the rule that produced it,
// so a reviewer can disagree with the rule rather than with a black box.
export const TIER = { CRITICAL: "critical", HIGH: "high", MODERATE: "moderate", LOW: "low", UNKNOWN: "unknown" };

export const TIER_ORDER = [TIER.LOW, TIER.MODERATE, TIER.HIGH, TIER.CRITICAL];

export function riskTier({ screened, protectedAreas = [], effort }) {
  // No records at all is not a low-risk finding, it is an absence of finding.
  if (effort === EFFORT.NONE) {
    return {
      tier: TIER.UNKNOWN,
      reason: "No occurrence records in this area. The screening returned nothing to assess, which is not the same as finding nothing at risk.",
    };
  }

  const count = c => screened.filter(s => s.cat === c).length;
  const cr = count("CR") + count("EX") + count("EW");
  const en = count("EN");
  const vu = count("VU");
  const nt = count("NT");
  const overlapping = protectedAreas.filter(p => p.overlaps);
  const strictOverlap = overlapping.filter(isStrict);
  const near = protectedAreas.filter(p => !p.overlaps && p.distanceKm != null && p.distanceKm <= 5);

  if (cr > 0) return {
    tier: TIER.CRITICAL,
    reason: `${cr} Critically Endangered ${cr === 1 ? "species" : "species"} recorded in the study area.`,
  };
  if (en > 0 && overlapping.length > 0) return {
    tier: TIER.CRITICAL,
    reason: `${en} Endangered species recorded, and the study area overlaps ${overlapping.length} protected ${overlapping.length === 1 ? "area" : "areas"}.`,
  };
  if (en > 0) return {
    tier: TIER.HIGH,
    reason: `${en} Endangered ${en === 1 ? "species" : "species"} recorded in the study area.`,
  };
  if (strictOverlap.length > 0) return {
    tier: TIER.HIGH,
    reason: `The study area overlaps ${strictOverlap.length} strictly protected ${strictOverlap.length === 1 ? "area" : "areas"} (IUCN category I-IV).`,
  };
  if (vu >= 3) return {
    tier: TIER.HIGH,
    reason: `${vu} Vulnerable species recorded in the study area.`,
  };
  if (vu > 0 || overlapping.length > 0) return {
    tier: TIER.MODERATE,
    reason: vu > 0
      ? `${vu} Vulnerable ${vu === 1 ? "species" : "species"} recorded in the study area.`
      : `The study area overlaps ${overlapping.length} protected ${overlapping.length === 1 ? "area" : "areas"}.`,
  };
  if (nt > 0 || near.length > 0) return {
    tier: TIER.MODERATE,
    reason: nt > 0
      ? `${nt} Near Threatened ${nt === 1 ? "species" : "species"} recorded in the study area.`
      : `A protected area lies within 5 km of the study area.`,
  };
  return {
    tier: TIER.LOW,
    reason: "No threatened species recorded and no protected area within 5 km.",
  };
}

// ---------- ranking ----------
// Sort order for the species list: concern weight first, then local record
// count as a tiebreak (a heavily recorded threatened species is a firmer
// finding than a single stray observation).
export function rankSpecies(list) {
  return [...list].sort((a, b) =>
    ((b.weight ?? -1) - (a.weight ?? -1)) ||
    (b.records - a.records) ||
    a.sci.localeCompare(b.sci));
}

// ---------- disclosure roll-up ----------
// The counts a TNFD or CSRD ESRS E4 disclosure actually asks for. Reported as
// counts of RECORDED species, with the survey-effort caveat travelling
// alongside so the number is never read as a census.
export function disclosureSummary({ screened, protectedAreas, effort, areaHa }) {
  const byCat = {};
  for (const s of screened) byCat[s.cat] = (byCat[s.cat] ?? 0) + 1;
  const threatened = screened.filter(s => THREATENED.has(s.cat));
  return {
    areaHa,
    speciesRecorded: screened.length,
    threatenedRecorded: threatened.length,
    byCategory: byCat,
    criticalHabitatCandidates: screened.filter(s => s.triggers.length > 0).length,
    protectedAreasOverlapping: protectedAreas.filter(p => p.overlaps).length,
    protectedAreasWithin5km: protectedAreas.filter(p => !p.overlaps && p.distanceKm != null && p.distanceKm <= 5).length,
    surveyEffort: effort,
    conclusive: effortIsConclusive(effort),
  };
}
