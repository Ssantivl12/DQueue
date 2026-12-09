# DQueue design interview

Updated: 2026-12-03 (America/La_Paz)

These working notes record decisions made after the protected
[starting baseline](BASELINE.md). They do not amend that historical record.

## Current activity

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

**Development guide.** The shared environment guide lives at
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
