# Fauna: field-to-report system for a solo ecological consultancy

Status: proposal, shaped around one named user. Nothing implemented.
Supersedes the public-contribution framing in `SURVEY-SPEC.md`, which is retained
because its threat model becomes live again at the pooling tier (phase 6).

## Who this is for

One ecologist, working solo in Scotland. Not "ecologists" as a market segment — one
person whose actual week we are trying to improve. Every decision below should be
checked against him, and several are explicitly flagged as assumptions to validate
before they are built (see `DISCOVERY-QUESTIONS.md`).

What he almost certainly does today: site data in Excel, boundaries in QGIS shapefiles,
field notes on paper or a phone, records bought from a Local Environmental Records
Centre as a spreadsheet, reports written from scratch in Word, everything on a laptop
and a Dropbox folder. That workflow is not broken enough to be replaced wholesale, so
the product has to win one stage at a time.

## The workflow it spans

The spine of the product. Everything else is in service of moving a job left to right.

```mermaid
flowchart LR
  A[Enquiry<br/>client sends a site] --> B[Desk study<br/>records + designations]
  B --> C[Survey design<br/>what, when, how much]
  C --> D[Field visits<br/>offline capture]
  D --> E[Evaluation<br/>framework rules]
  E --> F[Report<br/>drafted, then signed]
  F --> G[Archive<br/>defensible record]
```

Stage B already exists — it is the screening tool as built. Stages C through F are the
product. Stage G is what makes the whole thing defensible, and it is nearly free once
the rest exists.

**The wedge is not the database.** Nobody buys a database. The wedge is that stage B
auto-drafts the desk-study section of the report, and stage D flows into the same
document. The deliverable he sells is a Word file. Halving the time to produce a
defensible one is the entire pitch.

## What changed from the contribution spec

The previous spec defended a public evidence base against the party being screened. In a
private, single-practice tool that adversary largely disappears — an ecologist gaming his
own database is lying to his own client, which is a professional liability matter, not a
software one.

The mechanisms survive, reframed. They stop being defences and become the product's
strongest selling point:

| Was (a defence) | Is now (a feature) |
|---|---|
| R4 — effort locks before results | Method and effort are timestamped and immutable |
| R7 — mandatory attribution | Surveyor and credential on every record |
| Audit log | A chain of evidence that survives challenge |
| Verification workflow | Optional self-QA now; real QA if he ever subcontracts |
| Desk-study snapshot | A citable record of what the data said on the day |

Ecologists get challenged — by planning officers, objectors, and occasionally opposing
counsel — on exactly these points: what method, what effort, and whether absence was
properly established. An append-only record with locked effort is worth paying for on its
own.

**Retired:** the seven-attack threat model, verification as a gate, and public
publication as a core flow. All return at the pooling tier.

## The liability boundary

**The tool drafts; the ecologist signs.** It never submits anything, never asserts a
determination in his name, and every generated sentence is editable before it leaves.
This is not legal caution for its own sake — it is the only honest position for a tool
whose inputs it cannot verify, and it matches the professional reality that his name and
CIEEM membership are what the report's authority actually rests on.

Concretely: generated report text is a draft in a document he edits. No auto-send, no
"submit to planning portal", no confidence score presented as a conclusion.

## Survey window management

The feature I would build first after the desk study, and the one I would most want
validated, because if it lands it is worth more than the report generator.

UK ecological survey work is brutally seasonal. Bat activity surveys, breeding bird
surveys, great crested newt sampling, reptile surveys — each has a window measured in
weeks, each defined by published guidance, and several are temperature- or
weather-gated on the day. **Missing a window costs the client a year.** For a solo
consultant juggling several jobs, window management is a genuine operational risk, and
it is currently done in someone's head and a wall calendar.

What the tool can do that a calendar cannot: it knows the site, so it knows which
surveys the desk study implies, so it can say *"Glen Ample needs bat activity transects;
the window closes in three weeks; you have not booked a visit."*

```js
// framework modules declare windows; the scheduler is generic
{ survey: "bat_activity", scope: "bats",
  window: { from: "05-01", to: "09-30" },      // dates from published guidance
  dayConstraints: ["min_temp_c", "max_wind", "no_heavy_rain"],
  source: "Bat Conservation Trust survey guidelines" }
```

**Do not hard-code the dates or thresholds from memory.** They come from published
guidance, they are revised, and getting one wrong produces a survey that a planning
authority rejects. Encode them as data, cite the source on every entry, and have him
check the table before it ships.

## Architecture

### v1 has no server

The strongest scope decision available. One user, usually one device: sync is the hardest
part of this build and it buys almost nothing at first. Ship v1 as a local-first web app
with everything in IndexedDB and an explicit export/backup file. No accounts, no
database, no hosting bill, no data-protection surface.

Sync arrives in phase 4, when there is a second device or a second person — and by then
the data model will have been shaped by real use rather than by guesswork.

### Offline-first is mandatory, not a nice-to-have

Survey sites do not have signal. This is the constraint that kills field tools, so it
drives the design rather than being retrofitted:

- **PWA with a service worker**, installed to the home screen. Camera and GPS are
  available; the browser is a viable field client for a single user.
- **Per-project offline packs.** Before leaving, he downloads a project: map tiles for
  the site bounding box, the desk-study snapshot, the survey forms, the species lists.
  Explicit and visible, rather than a cache that silently misses. This turns the hardest
  constraint into a feature he can see working.
- **Map tiles are the real problem.** Tile pre-caching has licensing implications that
  vary by provider — check the terms of whichever basemap ships before building this.
- **Local writes never block on the network.** Every field action is a local write plus
  an append to an operation log.

### Sync, when it comes

For a solo user, genuine conflicts are rare, so a CRDT is over-engineering. Use an
append-only operation log with server reconciliation, last-write-wins per field, and
**surface the one real conflict case** — the same record edited on two devices while both
were offline — to the user rather than resolving it silently. A tool that quietly picks a
winner in survey data is a tool that loses a bat record.

## Data model

The hierarchy the previous spec lacked. Client and project are what make it a consultancy
tool rather than a site-screening toy.

```
client            the ecologist's customer
└─ project        a job: "Glen Ample extension, phase 2"
   ├─ site        a polygon; a project may hold several
   ├─ desk_study  an immutable dated snapshot (see below)
   ├─ survey      planned and executed: method, effort, scope, window
   │  └─ visit    one occasion: date, times, weather, surveyors
   │     └─ observation
   └─ report      generated document, versioned
```

Two levels that matter and are easy to miss:

**`visit`, distinct from `survey`.** A survey is the programme ("bat activity transects,
three visits"); a visit is one night on site. UK protocols require per-visit conditions —
temperature, wind, cloud, rainfall, start and end times, who attended. Without a visit
level those fields have nowhere to live, and they are exactly what gets scrutinised when
a survey is challenged.

**`desk_study` as an immutable snapshot.** A report cites what the record search returned
*on a date*. GBIF and NBN change continuously. So the desk study is captured once, stored
whole, and never silently re-queried — re-running it creates a new snapshot alongside the
old. This is a correctness requirement, not an optimisation: without it, reopening a
two-year-old project would quietly rewrite the evidence its report was built on.

## Pluggable evaluation frameworks

The engine's rubric becomes swappable. IFC PS6 stays, but it stops being the default —
it is project-finance machinery, relevant when a client has international lenders, and
rare in a Scottish planning context.

```js
// framework module interface
export default {
  id: "uk-scotland",
  name: "UK (Scotland) — statutory designations and protected species",
  windows: [ /* survey windows, as above */ ],
  evaluate(site, evidence) {
    return {
      findings: [ /* what was found, with provenance */ ],
      obligations: [ /* what it implies the client must do */ ],
      furtherSurvey: [ /* what cannot be concluded without more work */ ],
    };
  },
};
```

**The output shape changes, and this is the important part.** PS6 produces a risk tier.
A UK planning context produces *obligations and further-survey requirements* — which is
literally the content of a Preliminary Ecological Appraisal's recommendations section.
Getting that shape right means the framework output can be poured almost directly into
the report.

Ship two modules: `ifc-ps6` (port the existing logic unchanged) and `uk-scotland` (new,
default). The UK module needs to know about:

- **Statutory designations** — SSSI, SPA, SAC, Ramsar, NNR, and local designations,
  administered by NatureScot. These replace IUCN management categories as the
  protected-area vocabulary.
- **Protected species law** — the Wildlife and Countryside Act 1981, the Habitats
  Regulations and European Protected Species, and badger legislation. EPS licensing is a
  large share of the paid work, so "this is likely to need a licence" is a headline
  output, not a footnote.
- **CIEEM guidance** — the professional standard for appraisal and report writing, and
  therefore the structure the report generator should follow.

**None of the legal detail above should be encoded from memory, mine or anyone's.** It
is jurisdiction-specific, it changes, and a wrong obligation in a report is a serious
professional problem. Encode it as a reviewed data table with a citation per row, and
have him check it.

## Data sources

Replacing the global-first source list. All of these need their access terms and API
shape verified before building — I could not reach them from the environment this was
written in.

| Layer | Source | Why it changes |
|---|---|---|
| Species records, UK | **NBN Atlas** (and NBN Atlas Scotland) | Better UK coverage than the GBIF backbone; the national aggregator |
| Species records, global | GBIF | Retained as the underlay for scoping sites outside the UK |
| Bought records | **Local Environmental Records Centre** search | What he already pays for; import, do not replace |
| Designated sites | NatureScot open spatial data | SSSI/SPA/SAC/Ramsar boundaries, authoritative |
| Basemap | Ordnance Survey open data | OS-style mapping is what report figures are expected to look like |
| Protected areas, global | OpenStreetMap via Overpass | Retained for non-UK scoping only |

The LERC import deserves emphasis: he already buys those searches, they arrive as
spreadsheets, and reconciling them by hand is tedious. An importer that maps a LERC
export into the model is a small feature with disproportionate value, and it is the
natural on-ramp to the pooling tier later.

## Reporting

First-class, not an export button.

- **Output is DOCX.** Ecologists work in Word, they will not accept a PDF-only tool, and
  the report must remain editable after it leaves the system. Anything else is a
  non-starter.
- **Templates follow CIEEM report structure**, so the generated skeleton matches what he
  already writes.
- **Every figure traces back.** A number in the report links to the records that produced
  it. This is what makes the archive worth having, and it costs little if built in from
  the start rather than added later.
- **Versioned.** Report v1 issued to the client, v2 after comments — both retained
  against the project.

## Open questions

Flagged rather than assumed. Several would change the build materially:

1. Is window management genuinely a pain, or already solved by his calendar?
2. Does he want field capture at all, or is paper faster and the value entirely in desk
   study plus reporting? (A real possibility. Many ecologists are fast on paper.)
3. Phone, tablet, or ruggedised device in the field — and iOS or Android?
4. What does his LERC export actually look like?
5. Which report types dominate: PEA, EcIA, protected species reports, something else?
6. Does he ever subcontract, which would pull multi-user forward?

## Rollout

Ordered for one developer and one user, with the hardest thing deferred as long as
possible.

0. **Validate.** Sit with him for an hour before writing code. Cheapest phase, highest
   leverage.
1. **Desk study, productised.** The existing engine plus the client/project hierarchy,
   the UK/Scotland framework, and immutable snapshots. Local-only, IndexedDB, no server.
   Usable on its own the day it ships.
2. **Report generation.** DOCX from the desk study. This is the point at which it starts
   saving him real hours, and it is achievable without any field capture.
3. **Survey design and windows.** The scheduler, the window table, the reminders.
4. **Field capture.** Offline PWA, visits, observations, photos, offline packs. The
   biggest build; deliberately fourth.
5. **Sync and multi-device.** Only once there is a second device to justify it.
6. **Pooling.** Sharing with a records centre, a consortium, or GBIF publication — at
   which point `SURVEY-SPEC.md`'s threat model becomes relevant again, because the data
   stops being his alone.

Phases 1 and 2 together are a product. If the project stopped there it would still be
worth having, which is the property to aim for at every phase boundary.
