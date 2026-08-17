# Surveyor contributions: specification

> **Superseded by `PRODUCT-SPEC.md`, and retained deliberately.**
>
> This document specified contributions to a *public* screening tool, where the party
> being assessed can write to a shared evidence base. The product direction has since
> moved to a private, single-practice tool, which removes that adversary — so the
> threat model below is not live today, and the mechanisms it prescribes (R4, R7, the
> audit log) survive in `PRODUCT-SPEC.md` reframed as defensibility features rather
> than defences.
>
> It is kept because the threat model becomes live again at the pooling tier
> (`PRODUCT-SPEC.md` phase 6): the moment data is shared beyond one practice, every
> attack listed here applies again. Read it then, not before.

Status: proposal. Nothing here is implemented.
Canonical copy — review changes to this file, not to any rendered version of it.

## Why build this

Fauna cannot currently tell *"nothing lives here"* apart from *"nobody has looked."*
That gap is not a bug in the model; it is a property of the data. GBIF occurrence
records carry no effort metadata, so no volume of them can establish absence. The tool
handles this honestly — zero records returns **No data**, never **Low** — but honest is
not the same as useful, and a client paying for due diligence needs a defensible
negative finding, not a shrug.

A real survey carries what GBIF lacks: method, effort, target scope and date. Sixty
camera-trap nights across a 90 ha plot that detect no felids is evidence about felids.
That is the single thing surveyor contributions add that nothing else can, and it is the
reason to build this rather than simply telling surveyors to publish to GBIF.

**Design consequence.** Because effort-aware absence is the product, effort metadata is
not an optional field on a contribution form. It is the contribution. A record without
method and effort is an occurrence, and occurrences already have a home: GBIF.

## Threat model

Contributions invert the tool's trust position. Today every input is third-party; after
this, the party being screened can write to the evidence base. Assume the adversary is
the company under assessment, or a consultant paid by it, and that they want a lower
risk tier.

| # | Attack | Mechanism |
|---|---|---|
| A1 | Effort inflation | Submit many Least Concern records to push survey effort from *sparse* to *good*, converting an honest "we don't know" into a confident *Low*. |
| A2 | Selective omission | Record the common species, quietly omit the Critically Endangered one that was found. |
| A3 | Unearned absence | Assert "surveyed, not detected" without having surveyed. |
| A4 | Spatial displacement | Record genuine observations, shift coordinates outside the project boundary. |
| A5 | Stale evidence | Use a twenty-year-old survey to claim present-day absence. |
| A6 | Scope laundering | Run a bird survey, then treat it as evidence of absence for bats or ground mammals. |
| A7 | Retro-fitted effort | Adjust the declared effort after seeing which species turned up. |

A2 is the one that cannot be solved from inside the system, and the spec says so plainly
rather than pretending otherwise. See *What this does not solve*.

## Design rules

Seven invariants. Everything downstream follows from these, and any implementation that
breaks one has broken the product.

**R1 — Channels never merge.** GBIF-derived and contributor-derived evidence are stored,
counted, weighted and displayed separately, end to end. There is no combined record
count anywhere in the model, the UI, or the export. Provenance is not a display concern;
a PS6 screening used in due diligence must be able to show where every record came from.

**R2 — Contributed evidence may raise risk, never lower it.** A surveyor's detection of a
CR species escalates the tier exactly as a GBIF record would. A surveyor's *absence*
record can never, on its own, move a tier down. This single asymmetry defeats A1, A3 and
most of A2's payoff: there is no reward for the manipulation.

**R3 — Absence is a finding, not a score.** Effort-qualified absence surfaces as an
attributed, dated, method-stated sentence a reader can weigh — *"60 trap-nights,
Sept 2025, J. Okonkwo (MCIEEM), no felid detections"* — not as a silent adjustment to a
number. The value is delivered without the model ever being asked to trust it.

**R4 — Effort is declared before results.** Method, effort, target scope and polygon lock
on submission; observations attach underneath. Effort cannot be edited once observations
exist. Defeats A7.

**R5 — Absence binds only within declared scope.** A survey's `targetTaxonomicScope`
gates which taxa its absence evidence can speak to. A bird survey is silent about bats.
Defeats A6.

**R6 — Qualification requires verification.** Only a survey in `verified` state, meeting
the method-appropriate effort floor, inside its polygon, and within the freshness window
can qualify an absence. Unverified surveys still display; they simply cannot qualify.

**R7 — Attribution is mandatory and travels with the data.** Every contributed record
names its surveyor and credential in the UI and in every export. A named ecologist
signing a false absence carries professional liability, which is a stronger deterrent
than any validation rule.

## Evidence flow

```mermaid
flowchart LR
  G[GBIF occurrences] -->|presence only| GC[GBIF channel]
  S[Surveyor records] --> SC[Survey channel]
  GC -->|raises tier| T[Risk tier]
  SC -->|detections raise tier| GATE{{one-way gate<br/>R2}}
  GATE -->|escalate| T
  SC -->|non-detections| F[Attributed absence finding]
  F -.->|never lowers| T
  GC -.->|effort computed<br/>GBIF-only| E[Survey effort grade]
```

The dashed edges are the point of the diagram: absence evidence reaches the reader
without reaching the tier, and the GBIF effort grade is computed from GBIF records alone,
so contributed volume cannot inflate it.

## Data standard

Build on **Darwin Core** from the first migration. It is the biodiversity data standard,
it makes GBIF publication nearly free, and it keeps the data interoperable rather than a
silo. Two structural choices:

- **Event Core with an Occurrence extension** — GBIF's "sampling event" dataset type.
  This is the shape that carries effort; a flat occurrence list is not.
- **Humboldt Extension for Ecological Inventories** — the TDWG extension purpose-built
  for inventory completeness and effort (`samplingEffort`, `isAbsenceReported`,
  `targetTaxonomicScope`, and related terms). It is exactly this problem's standard.
  Confirm the current term list against the TDWG ratified version before implementing;
  the terms below are the intent, not a verified verbatim mapping.

Terms worth naming explicitly because the model depends on them:

| Darwin Core term | Role here |
|---|---|
| `occurrenceStatus` | `present` / `absent` — the field that makes non-detection expressible |
| `organismQuantity`, `individualCount` | abundance, which GBIF records rarely carry |
| `samplingProtocol`, `samplingEffort` | the survey's method and effort |
| `coordinateUncertaintyInMeters` | required; drives the containment check (A4) |
| `basisOfRecord` | `HumanObservation`, `MachineObservation`, `PreservedSpecimen` |
| `occurrenceID` | stable, globally unique — the deduplication key after publication |

## Schema

Postgres with PostGIS, RLS on every table. Supabase is the obvious host; the repo already
used that pattern upstream.

```sql
create type survey_method as enum (
  'point_count', 'line_transect', 'camera_trap', 'mist_net',
  'acoustic_recorder', 'live_trap', 'spotlight', 'incidental');

create type survey_status as enum ('draft', 'submitted', 'verified', 'disputed');
create type taxon_scope   as enum ('birds', 'bats', 'ground_mammals', 'arboreal_mammals');
create type occ_status    as enum ('present', 'absent');
create type evidence_kind as enum ('photo', 'audio', 'specimen', 'sign', 'sighting');

create table orgs (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now());

create table memberships (
  org_id uuid not null references orgs on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  role text not null check (role in ('owner', 'surveyor', 'viewer')),
  primary key (org_id, user_id));

-- the Event. Effort is declared here and locks on submission (R4).
create table surveys (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs on delete cascade,
  area geography(Polygon, 4326) not null,
  started_at date not null,
  ended_at date not null,
  method survey_method not null,
  effort_value numeric not null check (effort_value > 0),
  effort_unit text not null,          -- trap-nights, count-minutes, km, recorder-nights
  target_scope taxon_scope[] not null check (array_length(target_scope, 1) > 0),
  reports_absence boolean not null default false,
  surveyor_name text not null,        -- R7: attribution is not optional
  surveyor_credential text,
  protocol_ref text,                  -- citation or URL for the published protocol
  status survey_status not null default 'draft',
  submitted_at timestamptz,
  verified_by uuid references auth.users,
  verified_at timestamptz,
  notes text,
  created_at timestamptz not null default now(),
  check (ended_at >= started_at));

-- the Occurrence. occurrence_status = 'absent' is how non-detection is recorded.
create table observations (
  id uuid primary key default gen_random_uuid(),
  survey_id uuid not null references surveys on delete cascade,
  occurrence_id text not null unique,          -- Darwin Core occurrenceID
  gbif_species_key integer,                    -- null until taxon match succeeds
  scientific_name text not null,
  occurrence_status occ_status not null default 'present',
  individual_count integer check (individual_count >= 0),
  observed_at timestamptz not null,
  geom geography(Point, 4326),
  coordinate_uncertainty_m numeric,
  basis_of_record text not null default 'HumanObservation',
  evidence_type evidence_kind,
  evidence_url text,
  identified_by text,
  identification_confidence text check (
    identification_confidence in ('certain', 'probable', 'tentative')),
  created_at timestamptz not null default now());

create table survey_publications (
  survey_id uuid primary key references surveys on delete cascade,
  gbif_dataset_key text not null,
  doi text,
  published_at timestamptz not null default now());

create table audit_log (
  id bigserial primary key,
  actor uuid references auth.users,
  action text not null,
  survey_id uuid references surveys,
  detail jsonb,
  at timestamptz not null default now());
```

Constraints that enforce the invariants rather than trusting the client:

```sql
-- R4: effort fields immutable once the survey leaves draft
create or replace function lock_submitted_survey() returns trigger as $$
begin
  if old.status <> 'draft' and (
       new.method       is distinct from old.method
    or new.effort_value is distinct from old.effort_value
    or new.effort_unit  is distinct from old.effort_unit
    or new.target_scope is distinct from old.target_scope
    or not st_equals(new.area::geometry, old.area::geometry)) then
    raise exception 'effort and scope are immutable after submission';
  end if;
  return new;
end $$ language plpgsql;

create trigger trg_lock_survey before update on surveys
  for each row execute function lock_submitted_survey();

-- R4: observations may only be attached to a survey that is not still a draft,
-- and never to one already verified
create or replace function guard_observation() returns trigger as $$
declare s surveys%rowtype;
begin
  select * into s from surveys where id = new.survey_id;
  if s.status not in ('submitted') then
    raise exception 'observations attach only to submitted surveys';
  end if;
  -- A4: containment, allowing for stated coordinate uncertainty
  if new.geom is not null and not st_dwithin(
       new.geom, s.area, coalesce(new.coordinate_uncertainty_m, 0)) then
    raise exception 'observation falls outside the survey area';
  end if;
  return new;
end $$ language plpgsql;

create trigger trg_guard_obs before insert on observations
  for each row execute function guard_observation();
```

RLS, org-scoped, on every table:

```sql
alter table surveys enable row level security;

create policy surveys_read on surveys for select
  using (exists (select 1 from memberships m
                 where m.org_id = surveys.org_id and m.user_id = auth.uid()));

create policy surveys_write on surveys for insert
  with check (exists (select 1 from memberships m
                      where m.org_id = surveys.org_id and m.user_id = auth.uid()
                        and m.role in ('owner', 'surveyor')));

-- verification cannot be self-granted
create policy surveys_verify on surveys for update
  using (exists (select 1 from memberships m
                 where m.org_id = surveys.org_id and m.user_id = auth.uid()
                   and m.role = 'owner'));
```

## Survey lifecycle

```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> submitted: effort, scope and area lock (R4)
  submitted --> verified: countersigned by org owner or third party
  submitted --> disputed: flagged
  verified --> disputed: flagged
  disputed --> verified: resolved
  verified --> [*]: may qualify absence (R6)
  note right of draft
    observations rejected
  end note
  note right of submitted
    observations accepted
    displays, cannot qualify
  end note
```

Only `verified` qualifies absence. `submitted` and `disputed` surveys still appear in the
panel, attributed, with their status stated — visibility and qualification are separate
questions.

## Model changes to `fauna.js`

The engine stays pure and stays offline-testable. Four changes.

**1. Species carry an evidence channel breakdown, not a merged count.**

```js
// replaces the bare `records` integer on a screened species
sp.evidence = {
  gbif:   { records: 412 },
  survey: { detections: 3, surveyIds: ["srv_7a1"], verified: true },
};
```

`records` remains as the GBIF count for backward compatibility with the current panel and
export; it is never incremented by contributed data (R1).

**2. `surveyEffort()` is unchanged and stays GBIF-only.** This is load-bearing: it is the
function that grades whether absence of records means anything, and it must not be
reachable by contributed volume (A1). Contributed effort gets its own function.

```js
// new, independent of surveyEffort()
export function surveyAdequacy({ method, effortValue, effortUnit, targetScope, taxonGroup, ageYears })
  // -> { adequate: bool, reasons: string[] }
```

**3. `riskTier()` gains a contributed channel and a qualification flag.**

```js
riskTier({ screened, protectedAreas, effort, contributed })
  // -> { tier, reason, qualified: bool, qualifiers: [...] }
```

Rules, in order:
- contributed **detections** of CR/EN/VU enter tier evaluation identically to GBIF
  detections — same thresholds, same reason lines, with the reason naming the surveyor;
- contributed **non-detections** are never consulted when computing `tier`;
- `qualified` may only be set true when the tier is already `LOW`, and then only if every
  taxon group in scope has an adequate, verified, in-window survey.

`TIER` does not gain a member. A qualified low renders as **Low (survey-qualified)** off
the `qualified` flag, so tier ordering and every existing assertion stay intact.

**4. New export: attributed absence findings.**

```js
export function absenceFindings({ surveys, screened })
  // -> [{ scope, method, effort, dates, surveyor, credential, verified,
  //       adequate, taxaNotDetected: [...], statement }]
```

`statement` is the sentence the panel renders. The model composes it so the phrasing
cannot drift between UI and export.

## Absence qualification

A non-detection qualifies only when all five hold:

1. survey `status = verified` (R6);
2. the taxon is inside `target_scope` (R5);
3. effort meets the floor for that (method, taxon group);
4. survey end date within the freshness window;
5. the screened polygon is contained by the survey polygon — a survey of part of a site
   says nothing about the rest.

**The effort floors and freshness window are policy, not physics.** Ship them as a
configuration table with conservative placeholders and a prominent note that a qualified
ecologist must set them per region and taxon before the feature is relied on. Inventing
authoritative-looking numbers here would be exactly the false precision the rest of this
codebase refuses.

```js
// design/adequacy.json -- PLACEHOLDER VALUES, require expert review before use
{
  "freshnessYears": 5,
  "floors": [
    { "method": "camera_trap",       "scope": "ground_mammals", "min": 60,  "unit": "trap-nights" },
    { "method": "acoustic_recorder", "scope": "bats",           "min": 10,  "unit": "recorder-nights" },
    { "method": "point_count",       "scope": "birds",          "min": 240, "unit": "count-minutes" }
  ]
}
```

The rigorous version of this question is occupancy modelling with detection probability
(MacKenzie et al. 2002), which estimates how likely a survey of given effort was to detect
a species that is present. An effort floor is a screening approximation of that, and the
UI should say so rather than implying a detection probability it has not computed.

## Publication path

Two tiers, chosen per survey.

**Private (default).** Records stay org-scoped under RLS and enter the screening only for
that org's users. This is the path consultants can actually use, because survey data is
routinely under NDA or tied to pre-acquisition due diligence.

**Public.** An explicit action exports the survey as a Darwin Core Archive (Event core +
Occurrence extension + Humboldt extension) and registers it with GBIF, via an IPT
instance or the GBIF registry API. After publication the records return through the normal
GBIF read path and become visible to everyone.

**Deduplication is required at that moment**, or a published survey is counted twice —
once from the private table, once from GBIF. Match on Darwin Core `occurrenceID`, which is
why it is `unique` in the schema and why it must be minted at creation rather than at
export. Once a survey is published, suppress its private copy from the screening and read
it back from GBIF, so there is exactly one path to every record.

## What this does not solve

**Selective omission (A2) is undetectable from inside the system.** If a surveyor finds a
Critically Endangered species and does not record it, no schema constraint, verification
step or model rule will notice. The mitigations are all external: mandatory attribution
and professional liability (R7), the fact that a lender or regulator can commission an
independent survey, and R2 ensuring that the *absence* of a record never buys a lower
tier on its own. Say this in the product, not just in this document — a tool that implies
it has audited what it cannot audit is worse than one that admits the boundary.

Also unaddressed, deliberately, in the first version: taxon matching of contributed names
to GBIF keys (needs a review queue for ambiguous matches), inter-observer reliability, and
any notion of survey quality beyond effort volume.

## Rollout

The phases are ordered because each depends on the one before it.

1. **Channel separation in the model.** Implement R1 and R2 in `fauna.js` and the panel
   against an empty contributed channel. No backend, no schema, ships behind no flag —
   the model simply becomes ready. Fully covered by the existing offline test suite.
2. **Private contributions.** Schema, RLS, triggers, a contribution form, and the panel
   section that displays contributed records as a distinct, attributed channel.
3. **Verification workflow.** The state machine, countersigning, the dispute path.
4. **Absence findings.** `absenceFindings()` and the panel rendering — display only, still
   no tier effect.
5. **Absence qualification.** The adequacy table, expert review of its values, and the
   `qualified` flag. Last, because it is the only step that lets contributed data change
   what the tool concludes.
6. **GBIF publication.** Darwin Core Archive export, registration, deduplication.

Phase 1 is worth doing regardless of whether the rest is ever built: it costs little, it
is pure model work, and it makes the current panel state its provenance explicitly.
