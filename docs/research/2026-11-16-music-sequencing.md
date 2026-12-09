# Existing music-sequencing systems: evidence and reusable guides

Research date: 2026-11-16 (America/La_Paz).

Follow-up: [Listening intent and existing Spotify features](2026-11-16-intent-and-existing-solutions.md)
assesses a subsequently supplied AI argument and the user's round 3 answers.
In particular, adaptive redirection is now part of the intended behavior, with
its exact policy unresolved; audio mixing is excluded entirely. Alternatives
discussed below remain research background rather than a feature roadmap.

Scope: improve the playback order of a listener-chosen song pool, in an
investigation the user also intends to use personally. Wider usefulness is
welcome. These are research findings and recommendations, not accepted design
decisions. The protected [starting baseline](../BASELINE.md) is unchanged;
[design notes](../DESIGN-NOTES.md) record the user's subsequent answers.

## Assessment

Existing systems already implement several plausible solutions. **Try Spotify
Smart Reorder and SmarterPlaylists' Multi-Objective Sequencer before defining a
custom implementation.** For a reproducible technical investigation, the best
starting guides are the 2017 graph-based sequencing paper and the 2025 coherence
paper with public code. Spotify's 2023 study supplies stronger evidence that
sequential modeling can affect behavior, but depends on inaccessible proprietary
inputs. The evidence for each is detailed below.

My inference: DQueue is worth investigating if we can identify a concrete
listening requirement those tools fail to meet, and test whether another method
meets it. This research does not establish that custom ML is necessary or that
any method will improve the user's actual library.

## How this research was conducted

This is a focused review, not an exhaustive systematic literature review. Sources
include original papers, author repositories, official product documentation,
and current provider policies/changelogs. Search covered historical approaches
through work published or submitted by the research date. Earlier conversation
claims were treated as leads rather than evidence.

Distinguish evidence levels throughout:

- A documented capability establishes what its author says the system does.
- Public source establishes inspectability, subject to licensing and dependencies.
- Offline metrics establish performance on a particular mathematical task.
- Listening studies and online experiments establish measured outcomes under
  their own conditions; neither automatically generalizes to this listener.

No Spotify account was connected, playlist changed, software installed, model
run, or listening experiment conducted. Availability for this user's account,
devices and region remains untested. A repository being public does not imply
that its code or all of its data can be freely reused.

## First distinguish the tasks

| Task | What changes? | Why the distinction matters |
| --- | --- | --- |
| Same-pool reordering | Order, with membership held constant | Isolates the effect of sequence |
| Pool-based selection and sequencing | Which pool members play, plus their order | Can improve by omitting difficult tracks |
| Discovery or playlist continuation | Adds tracks from a wider catalog | Outside the agreed first experiment |
| Adaptive next-track choice | Choices change with session feedback | Requires feedback and a policy for interpreting it |
| Audio mixing | Cue points, overlaps, beat alignment or effects | Can improve a handover without improving song choice |

The user accepted sequencing a chosen pool, but has not yet specified whether
every track must play exactly once. The first two rows are therefore distinct
options, not an already settled requirement. A useful comparison must state
which task it evaluates.

## Existing tools to try or study

### Spotify Smart Reorder: the first practical comparator

Spotify announced Smart Reorder on **February 25, 2026**. Premium users can open
a playlist and use **Mix → Edit → Smart Reorder** to rearrange it using BPM and
key. This directly overlaps with chosen-pool ordering. The announcement does not
publish an optimization algorithm, personalization model, or controlled listening
evaluation. It establishes an existing feature to test, not that it solves the
user's complaint. [Official announcement](https://newsroom.spotify.com/2026-02-25/smart-reorder-playlist-mixing/).

Mixed Playlists have separate playback constraints: Spotify documents desktop
and mobile support, while transitions do not work through Spotify Connect.
These statements concern Mixed Playlists generally, not proof that Smart Reorder
is available on every device/account. Test the intended playback setup rather
than assuming it from a launch article. [Official support](https://support.spotify.com/us/article/mixed-playlists/).

### SmarterPlaylists MOS: the closest configurable guide

Its Multi-Objective Sequencer greedily builds an ordered output from a candidate
pool. Fourteen documented objective types include continuity relative to the
previous song, artist separation, run limits, and position-specific goals for
energy arcs. Hard constraints can stop generation. The guide recommends pools
larger than the output, so its success can involve selecting a subset. Numeric,
genre-list and text attributes use different distances; text distance is based
on alphabetic rank, not learned musical meaning. This is a strong heuristic
comparator, with no listening-quality validation identified here.
[MOS reference](https://smarterplaylists.playlistmachinery.com/docs/mos-reference).

An older public repository exists, but its correspondence to the current hosted
MOS/rewrite was not established. Do not assume the current sequencer is available
to copy merely because the project has a public repository.
[Public repository](https://github.com/plamere/SmarterPlaylists).

### Other useful implementations

| System | Documented approach | Value and material limits |
| --- | --- | --- |
| [Sort Your Music](https://github.com/plamere/SortYourMusic) | Sorts Spotify playlists by attributes such as tempo, energy or valence; repository documents a 2026 rewrite | Transparent single-attribute comparator. Sorting a column does not optimize a whole session; fresh-app feature access and reuse licensing need checking. |
| [Shufflr](https://github.com/valentjn/shufflr) | Combines acoustic, genre and harmonic distances, then solves a traveling-salesperson ordering problem | Concrete global-optimization guide; MPL-2.0. Archived April 12, 2026. Historical Spotify dependencies need rechecking; no controlled listening validation identified. |
| [bliss-rs](https://github.com/Polochon-street/bliss-rs) | Extracts audio features and supports customized song-distance metrics | Independent local-audio representation route; GPL-3.0. Needs usable audio, not just track identifiers. |
| [Blissify](https://github.com/Polochon-street/blissify-rs) | Uses bliss with a local MPD library; distinguishes similarity to the first song from a path following the previous song | Playable example and metric-learning lead. Not a Spotify integration or automatically an exact permutation of a chosen playlist. |
| [Mixxx Auto DJ](https://manual.mixxx.org/2.5/en/chapters/djing_with_mixxx.html#auto-dj) | Automates playback and crossfades with cue handling and optional random source additions | Useful playback reference; documented automation is not evidence of personalized next-song sequencing. |

Two native Spotify modes should not be confused with Smart Reorder. **Fewer
Repeats** generates multiple random orders and selects one scored for freshness
using recent listening; Standard Shuffle remains a separate mode. The reusable
idea is candidate generation followed by sequence scoring, without requiring a
large model. [Engineering explanation, November 2025](https://engineering.atspotify.com/2025/11/shuffle-making-random-feel-more-human).
**Smart Shuffle** introduces recommendations beyond the playlist, so it changes
membership and cannot stand in for a strict same-pool comparator.
[Smart Shuffle announcement](https://newsroom.spotify.com/2023-03-08/smart-shuffle-new-life-spotify-playlists/).

## Research that can guide DQueue

### 1. Similarity-based TSP sequencing, DAFx 2005

Pohle, Pampalk and Widmer arrange a fixed collection into a circular route using
timbral similarity and traveling-salesperson methods. They compare route cost,
runtime and genre-distribution properties. This gives a clear early comparator:
represent tracks, calculate transition costs, optimize a route. The reported
evidence concerns the optimization objective, not personalized satisfaction.
A circular route also differs from a finite session with a chosen opening song.
[Original conference paper](https://www.dafx.de/paper-archive/2005/P_220.pdf).

### 2. DJ-MC, AAMAS 2015

Liebman, Saar-Tsechansky and Stone learn separate preferences for songs and
transitions through online feedback and planning. Their human study involved
47 graduate students, shortened song playback, and explicit likes/dislikes.
Reported transition rewards improved relative to a greedy control, while song
rewards were comparable. Reusable lesson: ask separately whether a listener likes
a song and whether they liked hearing it after the previous one. Its small
sample, feedback burden and selection task limit transfer to everyday same-pool
listening. A public author implementation was not established in this review.
[Author paper](https://arxiv.org/pdf/1401.1880).

### 3. Automatic Playlist Sequencing and Transitions, ISMIR 2017

Bittner and colleagues separate ordering from audio mixing. Their weighted
timbre/tempo/key graph supports nearest-unvisited traversal, two-ended traversal
and circular TSP approximation. Greedy paths can leave poor final transitions.
In a small blind curator pilot of six playlist pairs, results varied: reported
average abrupt pairs fell from 4.2 to 2.4, but one playlist worsened from 2.7 to
3.3. Useful first guide, with heterogeneous evidence rather than a universal
quality guarantee. Extending both ends of a sequence also changes opener control.
[Conference full text](https://archives.ismir.net/ismir2017/paper/000086.pdf).

### 4. Context and order are different, 2018

Vall and colleagues compare random, popularity, collaborative-filtering and RNN
next-song prediction on two curated-playlist datasets. Context helped, but exact
song order did not appear crucial in their experiments; popularity bias also
mattered. This is counterevidence against assuming a more sequential model must
win. It does not refute listeners caring about order: predicting playlist
continuations is a different outcome from preferring one ordering of the same
tracks. [Author preprint](https://arxiv.org/abs/1807.04690).

### 5. Personal music tours, RecSys 2022

Gabbolini and Bridge studied music tours with spoken/textual links explaining
connections between songs. Interviews with 16 participants favored their greedy
generator over an optimizer; familiarity, arrangement and explanation diversity
mattered. This is adjacent evidence, not acoustic-sequencing validation. Its
lesson is that a mathematically optimal score can miss the experience people
value. The small student sample limits generalization.
[Author paper](https://arxiv.org/abs/2208.07807).

### 6. Spotify's optimization-based sequencing, CIKM 2023

Moor and colleagues model completion using track position and preceding-track
information, with proprietary features and interaction histories. Position-only
optimization is tractable; local-transition optimization is NP-hard and their
practical approach includes a greedy heuristic. Their online test involved
7 million users across more than 80 markets. Table 2 reports **+2.52% average
completions and −2.73% average skips within a session** relative to the Myopic
sequencer. These are behavioral outcomes, not direct satisfaction ratings or
promised DQueue improvements. No public code/data release was identified in the
inspected paper. Reuse the separation of preference estimation from sequencing,
and the comparison against a non-sequential model with comparable resources.
[Full paper](https://mounia-lalmas.blog/wp-content/uploads/2023/11/cikmmoor.pdf).

The authors' accompanying summary describes randomized logging and off-policy
evaluation. Those methods require known logging probabilities and suitable data;
ordinary playback history is not automatically equivalent experimental evidence.
[Author explanation](https://research.atspotify.com/2023/10/exploiting-sequential-music-preferences-via-optimisation-based-sequencing).

### 7. Album sequencing patterns, 2024

Neto and colleagues analyze professional album orderings and find positional
patterns in energy, valence and loudness, plus alternating changes between
neighbors. This suggests testing contrast and overall trajectory alongside local
similarity. Observed album conventions do not establish a personalized optimum
for a mixed listening pool. Historical Spotify features also complicate exact
reproduction. [Author preprint](https://arxiv.org/abs/2408.04383).

### 8. Coherence measurement and a reordering demonstrator, EPJ 2025

Schweiger, Parada-Cabaleiro and Schedl measure neighboring variation relative to
overall playlist variability, helping distinguish order from a homogeneous song
selection. Their demonstrator targets typical coherence, preserves endpoints and
inferred blocks, and prefers nearby swaps. These are author choices, not DQueue
requirements. It is deliberately simple and inefficient; listener response to
such tools remains future work. A good metric is therefore a diagnostic, not
proof of satisfaction. [Full paper](https://link.springer.com/article/10.1140/epjds/s13688-025-00531-3).

The public repository includes reordering code, formulas and cached results.
Its README says Spotify-retrieved data is not included and full recalculation
needs additional sources. An explicit reuse license was not established here.
This is an inspectable research guide, not a verified turnkey reproduction.
[Code and reproduction notes](https://github.com/hcai-mms/coh_analysis).

### 9. Feature arcs arranged by professionals, PLOS One 2025

Neto and colleagues asked 130 music professionals to arrange short jazz/classical
sets into hypothetical albums. Aggregate feature arcs emerged, rather than a
rule to maximize neighboring similarity. They used MIRtoolbox features and made
materials available through OSF. This strengthens the case for testing session
shape, but the short sets, constrained genres and authorial task differ from
daily mixed-queue listening. [Paper and materials link](https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0316963).

### 10. Production radio scheduling, 2025

An iHeartMedia/Princeton Consultants implementation separates song assignment
from sequencing and balances diversity, eligibility and transition rules with
optimization. The paper reports deployment to more than 100 stations and lower
segue-rule violations. Its appendices include formulations and a heuristic.
This is strong engineering guidance for explicit constraints and explaining
infeasibility, rather than evidence of personal queue satisfaction. Station goals
and business commitments are not DQueue requirements.
[INFORMS implementation paper](https://pubsonline.informs.org/doi/10.1287/inte.2025.0248).

### 11. DJustify, October 2026 preprint

Hsu and colleagues combine next-track choice, cueing and effects in an LLM
planning/checking loop. It was submitted to ICASSP 2027; peer review was not
established as of this review. Their blind tests and ablations are interesting,
but the reported Spotify comparator is a reimplemented crossfade, not Spotify's
current full product. Story tests also change song selection, not only order.
Full audio and substantial preprocessing are required. Treat this as frontier
work for possible future DJ mixing, not evidence that DQueue needs an agent loop.
[Full preprint](https://arxiv.org/html/2610.33434v1).

## Data and playback feasibility

### Spotify access: update the assumptions before following tutorials

Spotify's November 2024 announcement restricted Audio Features, Audio Analysis,
Recommendations and other functionality for new use cases. Existing extended-mode
apps were treated differently. A hosted tool displaying features, or an endpoint
having a reference page, does not establish access for a new DQueue application.
[Official API change](https://developer.spotify.com/blog/2024-11-27-changes-to-the-web-api).

Current Development Mode documentation requires a Premium app owner and limits
an app to five authenticated allowlisted users. Extended access has organizational
eligibility requirements that should not be assumed attainable for this project.
[Quota modes](https://developer.spotify.com/documentation/web-api/concepts/quota-modes).
The July 2026 update increased the client-ID limit from one to 25 per developer,
with a shared developer-level quota budget. Older February guidance is stale on
that detail. More client IDs do not mean unrestricted public distribution.
[July update](https://developer.spotify.com/blog/2026-07-23-web-api-quota-updates).

Playlist editing is documented: the current update path is
`PUT /playlists/{playlist_id}/items`, supporting reorder/replace operations under
the relevant authorization. This offers a potential output format, not permission
for all preceding analysis. [Update Playlist Items](https://developer.spotify.com/documentation/web-api/reference/reorder-or-replace-playlists-items).
Queue read/add operations are documented, but this review found no Web API
operation to atomically replace, clear or arbitrarily reorder an existing native
queue. Add-to-queue also warns about execution order with other playback calls.
[Queue reference](https://developer.spotify.com/documentation/web-api/reference/get-queue),
[add-to-queue reference](https://developer.spotify.com/documentation/web-api/reference/add-to-queue).

Spotify's Developer Policy §§III.7, III.13–14 restrict mixing/overlapping content,
analysis of Spotify Content/Service, and training or ingesting Spotify Content
into ML/AI models. Independently trained weights do not by themselves resolve
what inputs an integration may process. These are documented restrictions;
whether a particular independent-data integration fits requires reviewing its
concrete data flow. This report does not conclude that all playlist management
is prohibited or that personal use creates an exemption.
[Developer Policy](https://developer.spotify.com/policy).

A newer playback lead is Soloist, a headless client with local controls and
single-track mode. Each user needs their own API key, and builds expire after
90 days. It could be investigated as a personal adapter, but supplies neither
musical features nor a demonstrated arbitrary queue-reordering command.
[Official Soloist documentation](https://developer.spotify.com/documentation/soloist).

### Independent metadata and audio routes

| Source | Useful contribution | Limit that affects DQueue |
| --- | --- | --- |
| [MusicBrainz API](https://musicbrainz.org/doc/MusicBrainz_API) | Recording identity, ISRC lookup and metadata; public service documents one request/second and a meaningful User-Agent | Identity enrichment is not acoustic analysis; rate limits affect batch work. |
| [MusicBrainz licensing](https://musicbrainz.org/doc/About/Data_License) | Core data is CC0 | Supplementary data is CC BY-NC-SA 3.0; field choice matters. |
| [AcousticBrainz](https://acousticbrainz.org/), [data examples](https://acousticbrainz.org/data), [downloads](https://acousticbrainz.org/download) | CC0 acoustic descriptors and predictions keyed by recording MBID; archives of analysis submissions | Collection ended in 2022. Multiple submissions require reconciliation; overall catalog size does not establish coverage of this user's songs. |
| [ListenBrainz terms](https://listenbrainz.org/terms-of-service/) | An independent ecosystem of public listen data under CC0 | Population fit and behavioral-label meaning remain unmeasured. |
| [Essentia model catalog](https://essentia.upf.edu/models.html) | Pretrained embeddings, mood and valence/arousal models | Needs an audio waveform. Different training objectives and score scales do not give interchangeable similarity. |
| [Essentia licensing](https://essentia.upf.edu/licensing_information.html) | Explains software and pretrained-model licensing | Model weights, software, dependencies and audio have distinct terms; pretrained MTG models generally use CC BY-NC-SA 4.0. |
| [MTG-Jamendo](https://github.com/MTG/mtg-jamendo-dataset#license) | More than 55,000 tracks with tags, features and experimental splits | Does not provide this user's commercial-song catalog or transition-preference labels. Code, metadata and per-track audio licenses differ. |

ISRC matching is a useful route, not unquestionable identity ground truth.
Spotify's March 2026 changelog retained external identifiers. Corroborate matches
using recording/version, performer, title and duration rather than treating a
song title or first search result as enough. [Spotify changelog](https://developer.spotify.com/documentation/web-api/references/changes/march-2026),
[MusicBrainz recording-merge guidance](https://musicbrainz.org/doc/How_To_Merge_Recordings).

### Troi: a strong integration guide

MetaBrainz's Troi supplies inspectable pipelines for sources, similarity,
filtering, artist-redundancy reduction and playlist output. It can resolve
MusicBrainz-tagged local collections and export playable files; resolution can
fail when the collection lacks suitable recordings. Its GPLv2 repository is a
useful guide to identity and playback plumbing. It is not evidence that fixed-pool
transition preference is solved: documented LB Radio use of a playlist/recording
collection can involve random selection. [Repository](https://github.com/metabrainz/troi-recommendation-playground),
[technical introduction](https://troi.readthedocs.io/en/latest/introduction.html),
[local collection guide](https://troi.readthedocs.io/en/latest/user-guide.html),
[LB Radio reference](https://troi.readthedocs.io/en/latest/lb_radio.html).

## What is actually reusable?

| Need | Strongest starting guide | What still needs proving |
| --- | --- | --- |
| Improve listening immediately | Smart Reorder; MOS | Availability and satisfaction on the user's pool |
| Establish simple comparators | Feature sort; nearest neighbor; scored random candidate orders | Whether their objectives match the complaint |
| Improve an entire route | 2005 TSP; 2017 graph methods; Shufflr | Endpoint quality, runtime, diversity and listener preference |
| Measure order-sensitive structure | 2025 coherence formulas/code | Agreement between a diagnostic and actual listening |
| Learn personal transitions | DJ-MC; Spotify 2023 formulation | Useful independent inputs and enough reliable feedback |
| Preserve intended arcs and constraints | Album studies; MOS; radio optimization | Which constraints and trajectories this listener wants |
| Play an independent experiment | bliss/Blissify; Troi | Availability of the user's actual recordings |

These are reusable ideas and candidate references. Copying code requires
checking the exact revision, license and dependencies. Research code with missing
inputs may be suitable for studying a method even when full reproduction fails.

## Recommended investigation, pending user decisions

1. **Test existing solutions on the intended listening task.** Use a copy of a
   chosen pool with Smart Reorder and, if available, MOS. Record concrete failure
   cases: an inappropriate next song, repetitive runs, unwanted omissions, poor
   ending, or a mismatch with the intended session. No account changes are
   authorized or performed by this report.
2. **Define the remaining gap.** Decide whether the complaint concerns neighboring
   feel, musical handovers, session trajectory, repetition, or changing intent.
   A tempo/key comparator may already solve one and leave another untouched.
3. **Check representations on that same pool.** Measure matching and feature
   coverage, disagreement and missingness. Keep independent recordings/data
   separate from Spotify-derived inputs and output-control feasibility. A fixed
   sample size such as the earlier proposed 100 tracks is not yet a requirement.
4. **Compare a few explicit methods.** Candidate comparators: reproducible random
   shuffle, a transparent heuristic, nearest-neighbor/local search, and an
   existing tool. Add a learned method only when a hypothesis or observed failure
   gives it a reason to exist. These methods are proposals, not chosen architecture.
5. **Evaluate both transitions and sessions.** Hold track membership constant
   when testing order alone. Separate pairwise preference from session enjoyment,
   and report missing-data exclusions, bad final transitions and repetition.
   Randomize presentation and hide method labels where practical. Treat skips as
   ambiguous observations, not automatic negative preference labels. A personal
   result is useful; claims about other listeners require further evidence.

This sequence is my synthesis of the evidence above. It supplies a route to a
decision without committing the project to a model, framework or integration.

## Decisions for the next interview round

- Must the first usable result play the user's actual Spotify library, or would
  an independently playable collection satisfy the initial personal-use goal?
- What concrete listening failure must it improve beyond Smart Reorder/MOS?
- Must every pool member appear once, or may a session choose a subset?
- Does the listener want smoothness, controlled contrast, an arc, or a combination?

Later questions depend on these answers: how much manual feedback is acceptable,
which constraints are mandatory, when to adapt within a session, and what
evidence justifies more complexity. No architecture ADR is warranted yet.

## Remaining uncertainty

The decisive unknowns are personal rather than catalog-wide: coverage for the
user's songs, feature availability for an actual new application, desired
listener control, and whether any method improves real listening. Proprietary
product internals, regional/account availability and untested repositories remain
limits of this review. The findings support a focused comparison; they do not
establish a novel algorithm, a working integration, or an already validated vision.
