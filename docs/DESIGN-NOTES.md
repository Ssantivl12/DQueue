# DQueue design interview

Updated: 2026-12-16 (America/La_Paz)

These working notes record decisions made after the protected
[starting baseline](BASELINE.md). They do not amend that historical record.

## Current activity

### December 26 · Browser playback and direct queue control

The listener chose DQueue as the default web player even with Spotify Desktop
open. Queue changes must take effect without a separate send action on every
client. This implementation covers the browser. Android playback is deferred.
The browser registers a Spotify Web Playback SDK device and addresses one
track to it at a time. The next selection uses the latest DQueue order when
the SDK reports completion. The implementation infers completion from a paused
state at the duration or a rewind with evidence of completion. This can leave
a gap between tracks and depends on the browser delivering state changes.
The [browser checks](../scripts/check_web.py) simulate Spotify events. Real
listening still needs confirmation of transitions and perceived effort.

### December 16 · Independent playback and evaluation

The listener requested work on gaps outside connection and live testing.
The changes below apply to the working tree based on `6ca77f6`, including
the existing December 14 implementation. The numerical rules are engineering
choices for evaluation. The listener has not endorsed thresholds or judged
playback quality. The protected starting record and North Star remain unchanged.

- **Outcome.** The optional session sheet records satisfaction and effort
  (1–5 each) and optionally a count of automatic choices the listener had to
  correct. Each review captures the revision and denominator when submitted.
  An omitted count or zero denominator gives no rate. The ratio is ten times
  the reported count divided by automatic selections, including any active one.
  A revision can include selections without proof of playback. Deliberate
  redirections are excluded by the listener, never inferred from skips.
- **History.** `graph-v3` saves an optional player position on exit and closes
  interrupted passes. Existing rows retain their original context. Recent
  exposure uses the 50 most recently selected identified completions outside
  the current pass, ordered by insertion. Each repeat after the first adds
  0.015 cost up to 0.045. The adjustment only affects automatic ranking.
  No wall-clock timestamp, permanent skip penalty or new external data is used.
- **Transfer.** For each ordered pair of uniquely labeled personal occasions
  and direction, average the signed placement ratings within each distinct
  recording pair, then average those means. With three or more such pairs,
  apply 0.03 times this mean to unrated transitions between different identified
  recordings with unambiguous occasions. Exact votes always take precedence.
  Relabeling or deleting evidence affects subsequent calculations. The read-only
  comparison endpoint recalculates the eight candidates with no personal data,
  with labels, and with independent history. It omits time context in all three.
- **Sparse playlists.** Coverage measures comparable pairs by shared source
  signal before personal labels. A direction with no supporting candidates
  is reported. With neither features nor labels, independent ties rotate across
  passes and after consecutive skips. Unidentified openers initially break ties
  starting after the opener. This provides variety without claiming mood fit.
- **Playback.** An end notification could advance the replacement track before
  it played. The client now requires a playing event for that occurrence.
  The [web check](../scripts/check_web.py) covers this with disposable audio,
  skip, review, reload and another pass at 1280 and 375 px in Chrome.
- **Scale.** On Windows, a single isolated FastAPI TestClient run used repeated
  demo metadata with distinct synthetic IDs, a temporary database and no
  catalog. For 2,500 / 10,000 occurrences the initial play action took
  183 / 725 ms before and 138 / 484 ms after reusing anchor distances and
  requesting compact updates. Initial play payloads fell from 982,408 /
  3,935,569 bytes to 274 bytes each. Timing includes JSON decoding. These
  measurements exclude the network, rendering and realistic session history.
  The full response remains the default. `?compact=true` omits tracks unless
  the action adds one. History can still grow with playback.

The [comparator](../scripts/compare.py) uses the supplied manifest without
catalog enrichment or personal data. It reports its input SHA-256. Each method
uses every opener, with 30 seeded shuffles per opener. The experimental
two-step variant considers the three closest candidates and their best
continuation. It remains offline. Lower distance need not mean higher satisfaction.

| Manifest | Circular | Shuffle | Nearest | Two steps | DQueue |
| --- | ---: | ---: | ---: | ---: | ---: |
| Contrastes | 0.5408 | 0.6389 | 0.4408 | 0.4840 | 0.4443 |
| AcousticBrainz enriched JSON | 0.5869 | 0.5690 | 0.5519 | 0.5519 | 0.5550 |

The December 14 offline CSV figures refer to a different enrichment of the
same five tracks. On Contrastes the next estimate matched calm for 16/16
openers and energy for 13/16. Neither test measures personal preference.
Next evidence needed is coverage of a permitted personal sample and matched
listening sessions measuring satisfaction, effort and recovery after intent
changes. Live Spotify, mixed playback terms, Android and remote CI remain
unverified. No personal recordings were used in this work.

### December 14 · Music sources and personal context

The listener chose option A first. Browse, select and redirect music in
DQueue while Spotify plays it. The longer-term goal is option C, including
changes from Spotify, headphones or other devices. The listener also wants
local audio, with an optional combined queue that treats both origins equally.
The previous open question about where to start the session is resolved.

The listener's example was Daddy Yankee and Black Eyed Peas. Similar energy
and danceability alone do not establish that two recordings fit the same
occasion. Style is a soft comparison, independent of perceived intensity.
The initial heuristic gives comparable styles 35% of the base distance, and
personal occasions 40% of the final comparison when both sides have them.
These are experimental values. A shared occasion can bridge genres. No artist
is hard-coded. The manual queue always wins. The same-artist adjustment is
disabled across the entire mixed queue to avoid favoring one transport.

**Implemented boundaries.** Saved Spotify tracks and playlists require
authorization. The web client can open a loopback folder or combine it with
an external list. The client sends a single track to Spotify for a mixed
queue and changes transport manually. Playback outside DQueue can still
diverge. Independent labels can be consulted by exact identity. Mixed sessions
remain transient and cannot write personal feedback. Live account behavior,
external synchronization, mobile devices and the combined use under the
[Spotify Developer Policy](https://developer.spotify.com/policy) are unresolved.

**Reproduction.** See the [native pipeline](CATALOGO.md#descargar-limpiar-y-cruzar-el-catálogo)
and [current reports](http://127.0.0.1:8000/api/catalog/stats).
The starter run verified the six MediaEval files and 2,374,897 annotation
rows for 1,348,190 unique recording MBIDs. Of the 88,816 distinct IDs from the
AcousticBrainz sample, 50,906 matched a genre source and 31,921 matched more
than one. In a loopback API check, 2,500 MBIDs deliberately drawn from this
intersection returned 2,500 styles-bearing occurrences and 2,245 with mood
tags. That sample cannot predict coverage of the listener's playlists.
The independent reference build yielded 55,609 annotated Jamendo tracks
and 1,802 DEAM recordings with 259,997 averaged time points. Missing or
malformed metadata did not erase otherwise valid annotations. See
[Jamendo licensing](https://github.com/MTG/mtg-jamendo-dataset#license),
[DEAM annotations](https://zenodo.org/records/11400122) and the
[DEAM manual](https://cvml.unige.ch/databases/DEAM/manual.pdf). Use the
reference sets for noncommercial research and keep their namespaces distinct.

An isolated API instance opened the 16 licensed clips as local files,
served a partial audio request, saved two personal occasions and advanced
to a simulated external entry in a 17-entry session. The mixed session
rejected the evidence endpoint. This verifies selection and data boundaries.
Spotify credentials are still absent.

**Full run, December 14 at 02:38 in La Paz.** The [verified inputs and
measurements](research/sources/2026-12-14-catalog-metrics.json) cover 45
archives and metadata files totaling 53,129,144,009 bytes. The 30 prediction
shards contained 29,456,829 submissions. The final catalog has 7,564,215
distinct recording MBIDs. In 1,088,424 cases predictions for at least one
label fell on both sides of the 0.75 threshold. The median is an estimate,
and personal corrections take priority. Genre annotations match 1,342,861
recordings, including 714,481 with more than one source.

MusicBrainz export 20261210-162346 supplied 41,353,006 recording identities
and 6,398,788 unambiguous ISRCs. The acoustic join covers 1,622,611
recordings directly by ISRC and 39,088 more via unique redirects. A new
session uses the resolved acoustic MBID across sources while retaining
separate playback URLs and occurrences. The labels of an independent
recording can therefore follow it into a read-only mixed queue.

The local coverage endpoint resolved 694 of 2,500 ISRCs sampled by sorting
the complete unambiguous index by MD5. This includes 591 with mood tags and
205 with styles. Two positive controls sampled 2,500 direct matches and
2,500 redirected matches. Both returned features for every occurrence.
These samples measure catalog retrieval. They cannot estimate personal
coverage or satisfaction. The five-row offline import found features for
all five, styles for two and mean sequence distance 0.4961 versus 0.5472
over 30 shuffles per opener. This distance uses the ranking heuristic itself.
The user-facing measure remains satisfaction and effort in real sessions.

### December 13 · Prior decisions

The user designated the [North Star](../README.md#7-el-verdadero-criterio-de-éxito)
as protected. The primary outcome is satisfaction with the session and the
effort it took to get there. The user wants a similarity graph informed by
their own descriptions, unobtrusive learning from context available on the
phone, and Spotify as a source of playlists and playback controls. The user
approved proceeding with the personal dataset proposal. Specific signals,
weights and thresholds below are engineering choices for evaluation.

On December 13, the user clarified the goal of building a personal dataset
through use. For this listener, songs in their own playlists are already
liked. A skip means the listener wants to pass that occurrence now. Possible
reasons include recent overexposure, the current mood, timing or simply a
momentary choice. The action does not identify the reason or revoke liking.
This refines Q19, Q24 and Q28. The user wants to label music over time,
use as much relevant data as possible and improve their actual sessions.
Monetization is not a priority. Spotify is their only listening platform,
so do not assume access to a local audio collection.

The [dataset proposal and source checks](research/2026-12-13-diagnostico-y-antecedentes.md#aprendizaje-personal)
separate those goals from candidate controls, retention rules and experiments.
Listening data stays local. The user has not authorized exporting it or
subscribing to paid services.

### Listening with Spotify as the only player

The user endorsed the direction of keeping playback in Spotify while DQueue
builds a personal understanding of the music. This must work without owning
audio files or curating a second playlist. The following interaction is a
proposal. The current Spotify connector still disables learning.

For a first trial, start from a familiar playlist and choose any song in
DQueue. Preserve the manual queue and use the opening song to suggest what
follows. If the listener asks for more calm and deliberately chooses B after
A on several evenings, treat that as weak evidence of a contextual choice.
Only an explicit correction should replace the listener's description of B.
An occasional skip cannot identify the reason. A proposed transition or a
command sent to a player does not establish what the listener heard.

Test whether the listener normally controls the session from DQueue or from
Spotify and headphones. In the latter case the local sequence can diverge
from playback. Avoid attaching a judgment to an uncertain track or pair.
First measure how many versions in one representative playlist can be
identified from independent sources. Keep ambiguous recordings playable.
Before enabling a mixed flow, verify the permitted use of each signal and
the catalog linkage against the [Spotify integration review](research/2026-12-13-diagnostico-y-antecedentes.md#el-problema-de-reproducción).
If only independently supplied labels are available, measure their effect
separately. Compare later sessions with the same opener and pool on listener
satisfaction and effort, including whether a deliberate change was easy.

### Personal graph and evidence, December 13

- **Sequence.** Adapt the nearest-neighbor approach in [Bittner et al.,
  ISMIR 2017](https://archives.ismir.net/ismir2017/paper/000086.pdf) by growing
  forward from the listener's choice. Preserve the manual queue, passed
  occurrences and the rolling eight-song window. Compute distances on demand.
  The symmetric graph combines the existing distance with 25% perceived
  intensity difference when a personal label and two estimates are available.
  Automatic intensity uses directional tags, then a provisional combination
  of AcousticBrainz loudness and onset rate. Missing evidence is allowed.
- **Preferences.** A skip passes one occurrence. Two consecutive skips
  temporarily reduce continuity. Neither supplies a negative vote.
  In independent sessions, signed placement votes affect later calculations
  for the same ordered recording pair and direction by
  `0.18 × sum(votes) / (count + 2)`. Song ratings remain separate.
  A label changes the automatic window immediately. Placement votes apply
  when calculating later windows. No personal model weights have been trained.
- **Context.** The optional client signal is one of four six-hour local
  periods. No precise location, microphone, contacts or other apps are read.
  In Seguir, use a bias of at most 0.04 after three distinct identifiable
  recordings with intensity evidence were chosen or queued and finished in
  that period outside the current pass. Each recording counts once. Explicit
  direction overrides the bias. Personal corrections supersede estimates.
  The web opt-in persists locally. Native opt-in lasts for the app process.
- **Evidence.** The [SQLite layer](../dqueue/learning.py) preserves the pass,
  occurrence, previous recording, direction at entry, origin, optional period,
  estimated energy, outcome, revision and algorithm. A selection is an app
  event, not proof that audio played. Old votes with unrecoverable context
  remain available under pass zero and cannot influence transitions.
  Labels are editable per recording ID, or per occurrence if unidentified.
  An external addition forks the session in memory so the local data survives.
- **Spotify.** Playback sessions can read independently labeled recordings
  by exact identity. They never write listening evidence or use behavioral
  history. Next, previous, resume, pause and enqueue target the external
  player. DQueue still needs explicit resubmission to change the sent order.
  The [integration review](research/2026-12-13-diagnostico-y-antecedentes.md#el-problema-de-reproducción)
  records restrictions and open feasibility questions.

**Verification.** The web demo exercised audio, switching time context on and off,
changing neighbors, a skip, and a placement vote in an isolated database.
Automated tests cover migration, multiple passes, identity, opt-in and mocked
Spotify controls. On the five public recordings, switching between calm and
energy changed the next song for 0/5 openers with the original data and
5/5 with [the enriched sample](../data/acousticbrainz-example-enriched.json).
On Contrastes it changed 13/16. Run `python -m scripts.compare` with each
manifest. The [initial review](research/2026-12-13-diagnostico-y-antecedentes.md)
describes the earlier code at commit `6ca77f6`.

**Windows development check.** Used the shared development guide at
`%USERPROFILE%\Documents\Docs\Migracion-skills-utils-2026-12-09\entornos\desarrollo\README.md`
and the subscription model guide for development only. The user prefers
smaller models for bounded supporting tasks when useful. A focused review used
GPT-6 Luna at low effort. DQueue has no ChatGPT dependency.

On the December 13 working tree, `uv run --locked ruff check dqueue scripts tests`,
`uv run --locked pytest -q` (22 passed, one Starlette warning about the test
client), and `uv run --locked python -m scripts.compare` with the default,
original AcousticBrainz and enriched examples exited 0. The web commands
`npm --prefix client run typecheck` and `npm --prefix client run build:web`
exited 0 using a temporary npm 11.6.2 CLI via Node. Git Bash syntax and
simulated MusicBrainz release selection and reuse passed without downloading
the full dump. Both protected baseline files were unchanged.

**Still to measure.** Compare the unpersonalized order, personal labels,
then placement and time effects on later sessions. For matched openers,
ask which session was more satisfying and required less effort. Count unwanted
corrections per ten automatic choices separately from deliberate redirections.
Check new directions and the return of rarely heard tracks. These need actual
listener evidence. No personal repertoire, live device or Android run was
available for this check.

On December 3, the user authorized obtaining and processing data and developing
DQueue with FastAPI and React Native for UI. See the [implementation record](#first-implementation)
for the current scope and verification. The interview remains the source for
behavior choices, and the questionnaire retains the last ambiguous answers.

## Current design principles

- **KISS throughout:** familiar playlist browsing, choosing a song and ordinary
  play/resume. No mandatory starting-song prompt or separate mood setup.
- **Actual use:** the user's Spotify collections are central, including playlists
  with more than 2,500 and 800 tracks. Local testing is acceptable; a local-only
  listening product has not been accepted as a satisfactory fallback.
- **Separation of responsibilities:** the user wants Spotify primarily for playlist
  membership and playback controls, with DQueue doing sequencing. Independent data
  and ML remain candidates, subject to coverage and the concrete permitted data flow.
- **Interface:** FastAPI is the API framework. The client uses React Native with
  Expo, with the web target exercised first.
- **Definition before schedule:** the proposed two-week timebox was not accepted.
  No budget, deadline, unlimited spending or paid-service authorization is inferred.

## Working direction and recommended path

Recorded at the user's request to preserve the annotations and next steps.
This is an evidence-informed route to investigate, not a proven optimal plan or
authorization to begin implementation. The interview was paused when this route
was recorded; its current status is listed above.

**Target:** Follow the listener's desired musical direction within a chosen pool,
including deliberate mood changes. Opening choices establish context; skips and
manual changes can signal redirection. Preserve pool membership and exclude DJ
processing. Order stability between meaningful signals is accepted; exact signal
thresholds, timing and scoring remain unselected.

**Working hypothesis:** A controllable sequencing workflow could improve personal
listening satisfaction and reduce manual correction compared with available
controls, while preserving the pool. No improvement or novelty is established yet.

### Annotations to carry forward

- Existing sequencing methods and overlapping features do not establish that
  this exact workflow is solved. Missing documentation does not prove it is absent.
- Evaluate freshness, next-song fit and responsiveness separately; improvements
  in one do not establish improvement in the others.
- Follow listening intent, including requested changes. An intentional abrupt
  change can be correct; maximum smoothness is not the universal objective.
- A skip is an observation and possible redirect, not a definitive dislike label
  or an instruction specifying a new mood. Signal interpretation remains open.
- Preserve the whole pool without requiring every song to finish in a short
  session. An explicit skip passes that occurrence for the current run without
  automatic replay; explicit additions expand the pool. Final exhaustion and
  indefinite postponement still need explicit semantics.
- Personal usefulness, algorithmic novelty and broader demand are separate
  claims. Investigate the first without assuming the others.

### Suggested order of investigation

| Step | Evidence to retain | Decision it informs |
| --- | --- | --- |
| Describe representative listening cases | Initial pool and direction, normal continuation, deliberate redirect, skip without intended mood change | What successful behavior actually means |
| Compare available existing controls | Capability/access limits, concrete failures, satisfaction and correction effort; keep pool differences visible | Whether a meaningful personal workflow gap remains |
| Check data and playback feasibility | Recording matches, missing features, provenance, permitted data use and practical playback control for the actual pool | Whether the gap can be addressed in a usable system |
| Try simple independent methods if warranted | Reproducible comparisons with shuffle, transparent heuristics and a manually chosen reference sequence | Whether more complex modeling has a concrete reason to exist |
| Evaluate and revisit | Listener judgments, unwanted redirects, pool violations and correction effort; skips as supporting evidence | Continue, simplify, change direction or use an existing tool |

If an existing tool satisfies the practical need, reconsider a separate daily-use
application; reproduction and evaluation may still serve the investigation.
If a repeatable gap remains but usable data or playback is blocked, record that
constraint before investing in models. Continuing as a local-only product is
unresolved, not an accepted fallback. Additional complexity should follow an
observed failure and a testable hypothesis.

The [follow-up assessment](research/2026-11-16-intent-and-existing-solutions.md)
contains supporting sources and qualifications; the
[original research review](research/2026-11-16-music-sequencing.md) contains the
methods and implementation guides. Success thresholds and a final protocol are
not selected. Recording this path does not settle the remaining design branches.

## Round 1: user answers

1. **Purpose:** An investigation that the user also wants to use personally.
   Usefulness to other people would be a welcome outcome. Portfolio evidence
   remains part of the starting motivation; personal use is not to be deferred
   merely to produce an academic demonstration.
   User wording: "It'd be as a investigation but I wanna use it , and if it works
   for other people even better."
2. **First scope:** Sequence a listener-chosen song pool. Discovering songs
   outside that pool is outside the first experiment.
   User answer: "Yes — sequence a chosen pool".
3. **Protection:** The starting baseline and source transcript remain protected;
   working documentation and implementation may evolve within authorized scope.
   User answer: "Yes — protect baseline and source". The existing protection
   rule also requires explicit authorization to change the rule itself.

## Research request after round 1

Before continuing the design, research what other people and organizations have
already done. Look for an existing solution and reusable guidance rather than
assuming a custom implementation is necessary.

User wording: "Before we start I want you to do a deep research about what other
people/organizations did, because there we could find the solution or a good
guide".

## Design tree

- Purpose: investigation with actual personal use; wider usefulness welcome.
- Initial scope: sequence the whole listener-chosen pool, preserving membership.
  - One playlist initially; repeated entries and recording versions stay distinct.
  - Explicitly skipped occurrences are passed without automatic replay this run.
  - Starting context comes from ordinary song selection or resumed playback;
    there is no required opener selection step.
  - Queued songs, skips and manual changes signal direction for later choices.
  - Manual outside additions are allowed; automatic discovery is not selected.
  - The order is stable between meaningful signals; the user accepted adapting
    the uncommitted remainder without changing playing/completed history.
  - Still open: whether manual queue entries are strictly pinned in chosen order,
    exact redirect thresholds/timing, and behavior after every occurrence is passed.
  - Listening goal: next-song fit in mood, style and energy.
  - Listening intent may maintain a mood or deliberately change it. Maintaining
    the starting mood is not an unconditional objective.
  - Artist spacing and variety are soft preferences beneath listener intent.
  - Exhausting one mood should lead into suitable remaining music, not end playback
    while eligible unused entries remain. A global optimum is not promised.
  - Still open: measurable trade-offs, starvation of less-fitting entries and
    criteria for satisfactory transitions.
  - Mandatory restrictions define the pool before sequencing. Actual restrictions
    and filtering features have not been selected; Q23 awaits explanation/answer.
  - Missing-feature tracks stay eligible using an honest fallback. Learning useful
    labels from feedback is a research interest, not established musical ground truth.
  - Explicit exclusion: crossfades, beat mixing and all DJ functionality are
    outside project scope, not deferred features.
- Platform: Spotify playlists are the primary intended use; local testing is
  acceptable. A Spotify integration remains unverified and unselected.
- Evidence: the requested external research has been delivered.
  - Still open: what existing tools already satisfy the user's needs.
  - Still open: data availability for the user's actual songs.
  - Accepted: personal satisfaction and correction effort; occasional separate
    song/placement ratings; personal comparisons before involving others.
  - Accepted: session-local redirects; no automatic durable dislike inference.
  - Accepted: use a simple/existing solution if it meets the need.
  - Accepted: a small comparison and written continue/change/stop milestone, with
    data coverage as the user's primary current concern.
  - Still open: exact protocol, sample, thresholds and permitted learning inputs.
- Interface: API preferred; web/Android possible, framework not selected.
- Implementation and detailed architecture: not selected; implementation not started.

## Research delivered

The [existing-systems review](research/2026-11-16-music-sequencing.md) compares
native features, configurable tools, public implementations, sequencing papers,
data sources and current Spotify constraints. It recommends testing existing
tools before defining a custom implementation. The user has since accepted a
small comparative feasibility milestone (Q34); its precise protocol is not
selected and no account or playlist has been changed.

Research findings do not silently settle the remaining design questions.

## Round 2: user answers

- **Q4, personal usability:** Local testing is acceptable. Spotify playlists are
  the primary intended use. This permits a local experiment without treating a
  local-only result as fulfillment of the primary use case.
  User wording: "We could test with local, but the primarily use could be use
  spotify playlists".
- **Q5, listening goal:** Next-song fit in mood/style/energy is accepted.
  Crossfades, beat mixing and DJ features are excluded from the project entirely;
  they are not a later phase. User wording: "Yes, but no need for crossfades,
  beat mixing or any Dj thing ever".
- **Q6, membership:** Preserve the whole chosen pool in the initial ordering
  experiment. Improved results must not come from omitting awkward songs.
  User answer: "Yes — preserve the whole pool".

The research report remains a dated review of alternatives. Its discussion of
audio mixing is background, not a roadmap or an override of the Q5 decision.
Playback architecture, a particular algorithm and personal success criteria
remain undecided.

## Round 3: user answers

- **Q7, conflicting moods:** Coherent stretches and intentional changes are
  accepted, with the clarification that the main goal is to follow what the
  listener wants, including deliberately changing mood.
  User wording: "Completely, the main focus is to follow what the user wants and
  accompanying his mood even if he wanna \"force\" to change it".
- **Q8, starting context and redirection:** Opening song(s), including initially
  user-queued choices, establish the starting direction. Skips or manual song
  changes should act as redirect signals.
  User wording: "The first song (or songs if the user adds on the queue)
  determine an start point mode. But if the user skips or change the song it
  should be like a redirect signal".
- **Q9, order stability:** The user wants an intermediate approach, not acceptance
  of the proposed strictly stable order. Exact sensitivity, timing, and protection
  of manual queue choices are unresolved.
  User wording: "I'd say an intermediate point".
- **Q10, mandatory restrictions:** Accepted: explicit restrictions define a pool
  before sequencing; ordering preserves its membership. No particular filtering
  feature has been selected. User answer: "Yes".

## Follow-up assessment requested

The user asked to pause grilling and assess another AI's argument about whether
Spotify already solves the problem, adding the assessment to the docs.
The [follow-up research note](research/2026-11-16-intent-and-existing-solutions.md)
separates verified capabilities, hypotheses, and implications of round 3.

The user has not accepted a final architecture, adaptation policy, particular
model, evaluation protocol, or claim of novelty. The unresolved branches above
remain recorded for when the user chooses to resume the interview.

## Round 4: Q11–Q34 answers

The full [answer ledger](INTERVIEW-QUESTIONS.md#answer-status) records all answers,
including replacements for the assistant's recommendations. The current design
principles and tree above incorporate those answers.

The major changes are KISS as an explicit instruction for every design; ordinary
song selection/resume instead of a mandatory opener prompt; mood depletion causing
continued traversal of the remaining pool; and an API preference with optional
web/Android clients. KISS was added to the agent instructions as directly ordered;
the original baseline-protection text was left intact.

Two answers require care: Q15 explains mood depletion but not true exhaustion of
the entire pass, and Q16 makes manually queued songs hints without clearly settling
their ordering protection. Q23 explicitly requests an explanation before deciding.
Q31 does not accept abandoning Spotify for a local-only product. Q33 rejects
imposing the suggested timebox; it does not authorize unlimited expenditure.

The user considers data the biggest barrier and asks whether independent data and
usage-derived feedback can support ML while Spotify supplies playback. The
[data and learning note](research/2026-11-16-data-and-learning-boundaries.md)
separates the technical possibilities, missing evidence and platform constraints.
User feedback as preference evidence is an accepted research interest; automatic
inference of factual song moods or unrestricted Spotify-derived learning is not
established by that interest.

## Terminology clarification after round 4

The user requested a plain explanation of "playlist membership": the entries
already in the selected playlist define the initial pool; sequencing changes
their order. The glossary and questionnaire now make this explicit.

The same reply numbered its remaining answers 24 and 25, whereas the immediately
preceding questions were Q35 and Q36. Their likely correspondence is recorded
in the questionnaire without silently finalizing either policy.

## First implementation

The December 3 request moves DQueue from interview into implementation. The first
increment connects the independent demo catalog, a persistent FastAPI session
and a React Native interface. It preserves repeated occurrences, passes a skipped
entry for the current run, and continues through remaining moods. The heuristics
combine tag overlap, BPM and a volume measurement when available, with a stable
eight-track horizon. A manual selection reanchors that horizon. Two consecutive
skips trigger a modest adjustment. This threshold is provisional and can be
compared against user judgments.

The response numbering for Q35 and Q36 is still ambiguous. For this reversible
implementation, a pass stops when every occurrence is passed and can be restarted
explicitly. Manual queue entries keep their chosen order and inform the automatic
suffix. Q23 is implemented by starting from the selected playlist, with mood
preferences affecting its order.

**Data.** Downloaded 1,443 Incompetech catalog rows and 16 licensed original
recordings. The demo contains 16 playable 32-second excerpts. Its
[manifest](../data/demo.json) records individual sources, original checksums,
creator tags and tempo, and measured mean volume. The live AcousticBrainz
enricher retrieved features for all five featured MBIDs in the documented
[example](../data/acousticbrainz-example.json). These selected examples establish
the data route, while coverage of the user's playlist needs its own measurement.

**Comparison.** Across all 16 openers and 30 seeded shuffles per opener, the
playlist diagnostic was 0.4443 for DQueue and 0.6389 for shuffle on the same
occurrences. That distance is derived from the same features used to construct
the sequence. Listener ratings must establish whether the difference matters.
A repeated-demo scale fixture with 2,500 occurrences computed the first eight
choices in approximately 111 ms on the development host. This is a local
measurement on a repeated fixture.

**Spotify.** The optional loopback connector uses OAuth PKCE, reads an authorized
playlist and sends the visible sequence to a Spotify device on explicit request.
Independent features are looked up from the local catalog by exact ISRC.
Spotify-origin records are kept in memory for this flow, and feedback collection
is confined to independent sessions. Credentials, playlist coverage and device
behavior need verification with the user's account. Native queue rewriting and
automatic synchronization with the external client are open feasibility items.

**Development guide.** The original Linux environment guide was at
`/home/ssanti-deb/Projects/utils/entorno-desarrollo/README.md`. The project
uses its end-to-end verification approach and the commands in the [README](../README.md).

**Verification.** Nine API tests passed, including membership preservation,
concurrent revision checks and the Spotify import and OAuth entry contracts with
test data. Expo type checking and web export passed. Chromium exercised desktop
and narrow layouts, manual queue order, skip, automatic advance, preference
feedback, and resuming the paused position after reload. The local server returned
partial audio responses for media range requests. Android device playback and a
live Spotify account remain separate verification steps.

## Catalogue and interface update

The user made data collection and cross-source coverage the priority. The
[catalogue report](research/2026-12-03-catalogo-musical.md) records dataset
provenance, measured coverage and techniques taken from comparable projects.
The React Native interface adopts familiar library, playlist and queue
navigation. Its original cover uses the contour motif from
[Spotify Wrapped 2026](https://newsroom.spotify.com/2026-12-02/2026-wrapped-user-experience/).
