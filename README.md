# Fauna

Biodiversity risk screening on a map. Draw a plot of land anywhere on Earth and Fauna
tells you which birds and mammals have actually been recorded there, which of them are
threatened, whether the plot touches protected land, and which of the IFC Performance
Standard 6 critical-habitat criteria a full assessment would need to test. Built for
site screening — due diligence, siting studies, TNFD and CSRD groundwork — as a
screening tool: it tells you where to look and what to ask, it does not replace a field
survey by a qualified ecologist.

No build step, no backend, no API keys. Open `index.html` from any static server:

```
python3 -m http.server 8877
open http://localhost:8877
```

Screenings are shareable: the drawn area is encoded in the URL hash
(`#p=lat,lng;lat,lng;...`).

## How a screening works

1. You draw the study area: click to drop vertices, close the polygon by clicking the
   first point or double-clicking. One click screens a ~1 km plot, two clicks make a
   rectangle between the corners, Escape cancels.
2. Fauna asks GBIF which bird and mammal species have occurrence records inside the
   polygon, with a per-species record count and the year span of the record set.
3. Each species is resolved against the GBIF backbone (genus-level and subspecies
   matches are dropped) and given its IUCN Red List category.
4. For the species that could move the verdict — threatened and near-threatened only —
   a month histogram of local records is pulled to detect seasonal concentration.
5. Protected areas within ~5 km are fetched from OpenStreetMap via Overpass and tested
   for overlap with the polygon.
6. The result is screened against the PS6 critical-habitat criteria and reduced to a
   risk tier, a disclosure summary, and a ranked species list. CSV and JSON export.

## The screening model

There is no FAO EcoCrop for animals. The plant tool this was forked from scored species
against published climate envelopes; no equivalent envelope set exists for fauna, and
animals are not limited by the same axes — they are limited by habitat structure, prey
base, patch area and connectivity. So the question is inverted. Instead of asking which
species would tolerate this site, Fauna asks which species are *recorded* at this site,
and what their conservation status implies for anyone proposing to change the land.

The rubric is IFC Performance Standard 6 (2012) and its Guidance Note GN6 (2019), the
framework project finance already uses to decide whether land is critical habitat.

**Criteria screened** (`fauna.js`):

- **Criterion 1 — Critically Endangered / Endangered species.** Fires on the recorded
  presence of a CR or EN species. The published threshold is ≥0.5% of the global
  population *and* ≥5 reproductive units at the site.
- **Criterion 2 — endemic / restricted-range species.** Fires when a species' extent of
  occurrence is below 50,000 km², the GN6 restricted-range threshold for terrestrial
  vertebrates. EOO is not available keylessly, so this reports **unknown** for
  threatened species rather than passing them silently.
- **Criterion 3 — migratory / congregatory species.** No keyless authority publishes
  migratory status per species, and asserting it from memory would be exactly the kind
  of unsourced claim this codebase refuses elsewhere. So it is *derived*: the share of a
  species' local records falling in its best three consecutive months. An evenly
  recorded resident lands at 3/12 = 0.25; a strict seasonal visitor approaches 1.0. The
  0.70 cut is a screening heuristic, labelled as such wherever it surfaces.
- **Criteria 4 and 5** (threatened ecosystems, key evolutionary processes) are not
  screenable from occurrence data and are reported as unassessed rather than passed.

**Red List weighting.** CR/EN/VU/NT/LC follow the ordinal ranking of the IUCN Red List
Categories and Criteria v3.1. Two deliberate choices:

- **Data Deficient is weighted like a mid-threat species, not like Least Concern.** A DD
  species is one nobody has been able to assess, and treating "unassessed" as "safe" is
  the error screening exists to prevent.
- **Not Evaluated scores `null`** — no data — and stays out of the risk product
  entirely, the same discipline the plant engine applied to missing envelope fields.

**Risk tiers** are deterministic and every verdict states the rule that produced it, so
a reviewer can disagree with the rule rather than with a black box:

| Tier | Rule |
|---|---|
| Critical | any CR species recorded, or an EN species plus a protected-area overlap |
| High | any EN species, or overlap with a strictly protected area (IUCN I–IV), or ≥3 VU species |
| Moderate | any VU or NT species, or a protected area overlapping or within 5 km |
| Low | no threatened species recorded and no protected area within 5 km |
| No data | zero occurrence records — an absence of finding, not a finding of absence |

## Survey effort, and what a "Low" verdict is worth

This is the most important control in the tool. GBIF occurrence density reflects where
observers went, not where animals are: a roadside pasture near a university city
out-records a pristine forest interior by an order of magnitude. A Low risk reading over
land nobody has ever surveyed means *no records*, which is not the same as *no species*.

Every screening therefore reports a survey-effort level (none / sparse / fair / good)
from record count, species count and year span, and anything below "fair" attaches a
caveat to the verdict in the panel. Zero records does not return Low — it returns **No
data**, with a verdict line that refuses to read as clearance.

The same rule governs failures. When the protected-area lookup fails, the panel says the
section is *unknown*, never *empty*: an Overpass outage must never be presented as
evidence that land is unprotected.

## What this tool cannot see

Stated plainly, because a screening tool that oversells itself is worse than none:

- **Population fractions.** Every PS6 threshold is written as a share of a species'
  global population. Occurrence records cannot measure that. Fauna flags **candidate
  triggers for assessment** and never returns a critical-habitat determination.
- **Abundance.** A record count is an index of detection, not of how many animals live
  there. Ten records can be one bird seen ten times.
- **Cryptic and nocturnal species.** Bats, small mammals and night birds are
  systematically under-recorded everywhere, including in well-surveyed areas.
- **Habitat structure.** The engine sees species and boundaries, not vegetation, patch
  size or connectivity — the things that actually determine whether fauna persists.
  Land cover is the obvious next layer (see Extending it).
- **Protected-area coverage gaps.** OSM protected-area coverage is excellent in Europe
  and North America and uneven in parts of the tropics, and `protect_class` tagging is
  incomplete everywhere. A missing area is a false negative on the screen.
- **Reptiles, amphibians, fish, invertebrates.** Out of scope in this version. Amphibians
  are the most threatened vertebrate class, so this is a real gap, not a rounding error.

## Data sources

| Layer | Source | Access | License/terms |
|---|---|---|---|
| Occurrence records | GBIF v1 API | live, CORS, keyless | attribute GBIF |
| Red List categories | IUCN Red List, via GBIF's `iucnRedListCategory` | live, CORS, keyless | attribute IUCN |
| Protected areas | OpenStreetMap via Overpass | live, CORS, keyless | ODbL, attribution required |
| Climate | Open-Meteo ERA5 archive + CMIP6 | live, CORS, keyless | CC-BY 4.0 |
| Imagery | Esri World Imagery | tiles, keyless | attribution required |
| Labels | CARTO dark_only_labels | tiles, keyless | attribution required |
| Geocoding | Open-Meteo geocoding + BigDataCloud reverse | live, CORS, keyless | free tiers |

Gotchas the implementation already handles, listed so nobody rediscovers them:

- GBIF's `geometry` parameter takes WKT and requires **counter-clockwise winding**; a
  clockwise ring is read as the polygon's complement and silently returns the whole
  world minus your plot. `toWkt()` normalises winding and closes the ring, and
  `test/check.mjs` asserts it — it is the highest-consequence silent failure in the
  data layer.
- GBIF facet counts default to a limit of 10, which quietly truncates a species list;
  every facet call sets `facetLimit` explicitly.
- The GBIF backbone matches below species rank, so genus-level and subspecies records
  appear; results are gated on `rank === "SPECIES"`.
- `iucnRedListCategory` returns 404 for unassessed taxa. That is Not Evaluated, not an
  error, and is not logged as a failure.
- OSM splits large parks across many ways; areas are de-duplicated by name.
- Overpass rate-limits aggressively, so protected-area failure is modelled as unknown.

## Extending it

The layers are deliberately decoupled: `fauna.js` is a pure function of (species, site)
and imports nothing, `gbif.js` and `protected.js` own their own I/O, so each upgrade
below is local.

- **Add a taxonomic class**: add its GBIF backbone key to `TAXON_KEYS` in `gbif.js`
  (Amphibia 131, Reptilia 358, Insecta 216). Nothing in the model is bird- or
  mammal-specific.
- **Vendor IUCN range data** for Criterion 2: extent of occurrence per species is the
  one field the keyless path cannot supply. IUCN's spatial download needs an account and
  its terms restrict redistribution, so the pattern to follow is the one the plant app
  used for Kew WCVP: a build script that produces a compact vendored lookup keyed by
  GBIF species key, loaded as an optional layer that degrades to "unknown" when absent.
- **Land cover**: ESA WorldCover 10 m is the obvious habitat-structure layer. It turns
  "which species were seen here" into "which species could persist here", and it is the
  single biggest upgrade available to this model.
- **WDPA instead of OSM**: Protected Planet is authoritative; it needs a token, so it
  belongs behind the same optional-vendored-layer pattern.
- **Property boundary import**: the fork dropped the plant app's GeoJSON/KML/shapefile
  importer. For corporate screening it is worth porting back — it is self-contained.
- **Localisation**: this version is English-only. The fork removed a 12-language
  dictionary whose every string was about plants.

## Development

```
node test/check.mjs     # 81 assertions over the whole model layer, offline
test/smoke.sh           # deep-link render test; needs network and Chrome
```

`test/check.mjs` asserts every documented decision rule — including the ones whose
purpose is to refuse to answer: that zero records returns No data rather than Low, that
a threatened species with no range data reports Criterion 2 as unknown rather than
passing, and that a clockwise polygon is normalised before it reaches GBIF.

## Provenance

Forked from [Replantio](https://replantio.com), a reforestation-suitability tool by
Guilherme David, MIT licensed. The map, drawing, geometry, site-sampling and panel
architecture are its work and carried over largely intact. What was removed: the FAO
EcoCrop suitability engine, the Chapman-Richards growth and carbon model, 1,021 plant
species and their native-range, invasive and nursery-sourcing datasets, the Brazilian
forest-code legal module, and the plant i18n dictionary. The MIT copyright notice is
retained in `LICENSE`, as its terms require.

## Typography and palette

IBM Plex Sans (UI) and IBM Plex Mono (coordinates and data readouts), inherited: a
typeface family designed for technical products, chosen to read as a scientific
instrument rather than a consumer app. Red List categories carry the only saturated
colour in the interface, running warm-to-cool from CR to LC, so threat level is legible
before a word is read.
