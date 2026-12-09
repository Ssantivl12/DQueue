# Musical data, feedback and Spotify playback

Recorded: 2026-11-16 (America/La_Paz), following Q11–Q34.

## Assessment

The proposed responsibilities make sense as a design direction: Spotify supplies
the user's playlist and playback, while DQueue sequences its members. However,
three feasibility questions remain separate: **representation coverage**, **usable
learning inputs**, and **reliable playback control**. The split is not yet a
validated integration or a selected architecture.

The user wants to define the project well before imposing a schedule. KISS applies
to the whole design. An API is preferred; web/Android clients are possibilities,
and a framework or model has not been selected.

## Two kinds of data

| Information | What it can support | What it does not establish |
| --- | --- | --- |
| Recording identity and version | Match the playlist entry to the correct external record | Musical similarity or mood |
| Independently sourced acoustic features, tags or embeddings | Estimate relationships between recordings, including cold-start candidates | The listener's preferred next track in every situation |
| Explicit song/placement ratings | Learn or evaluate personal preference in context | An objective acoustic attribute or universal mood label |
| Skips, selections, queuing and playback observations | Candidate weak preference/redirect signals | A uniquely determined reason for an action |

Feedback can improve sequencing without Spotify-provided audio features as a
technical matter. DJ-MC is an existing research example of learning separate
song and transition preferences from listener feedback. It does not establish
that this exact Spotify integration is permitted, nor that reinforcement learning
is needed for DQueue. [Author paper](https://arxiv.org/abs/1401.1880).

For example, a simple learner could adjust how much this listener values energy
closeness versus style similarity, using suitable independently sourced features
and permitted feedback. This is a candidate experiment, not a selected model.
If a transparent heuristic works equally well, the accepted KISS principle favors
it over additional complexity.

## What usage-derived labels could mean

The user's interest in labeling through usage is promising as a hypothesis about
personal preference. An explicit positive placement rating is different from
observing that a song was not skipped. A skip may reflect repetition, an unwanted
section, or a desired change; timing/context and explicit feedback can help
interpret it, but do not make the interpretation certain.

Store observation, inferred preference and supplied musical attributes as
different kinds of evidence. In particular, do not turn "skipped after song A"
into a confident factual label such as "sad" or "wrong genre." Long-term learning
remains separate from the accepted session-local response to redirects.

Data sparsity matters even with a large playlist. For 2,500 distinct tracks there
are 6,247,500 possible directed pairs between different tracks. A small number of
personal sessions will not label all of them. Representations and simple shared
rules can help generalize, while explicit feedback can check whether the inferred
relationships fit the listener. This is an illustrative count, not a requirement
to construct or train on every pair.

## Independent musical representations

AcousticBrainz provides CC0 descriptors indexed by recording MBID, including mood
and acoustic information, but collection ended in 2022. It is a candidate source
for matching recordings, not evidence of coverage for this user's actual songs.
[Project documentation](https://acousticbrainz.org/).

Essentia's model catalog supplies pretrained representations/classifiers with
different objectives and licenses; examples require audio input. They can help
when suitable audio is actually available for processing. A Spotify identifier or
subscription is not itself that input. Existing precomputed features may avoid
the need to analyze audio locally, if the correct recording has coverage.
[Model documentation](https://essentia.upf.edu/models.html).

**Local execution** means running the experiment on the user's computer.
**A local music collection** means possessing playable audio files. They are
different requirements. A metadata-only ordering experiment can run locally over
the user's playlist with externally matched features; listening/output still
needs its own feasible playback route. The user has not agreed to replace their
Spotify collection with a separate catalog or accept a local-only final product.

## Spotify-origin signals are not automatically independent inputs

Spotify's Developer Policy III.13–14 restricts analysis of Spotify Content/Service
and ML/AI training or ingestion. Independently sourced weights and a playback-only
intention do not by themselves establish permission for Spotify-origin learning
inputs. [Developer Policy](https://developer.spotify.com/policy).

The Developer Terms define Spotify Content broadly, including metadata, playlists
and user data, and separately address ML use. Controlling a background Spotify
app is included in their streaming definition. [Developer Terms](https://developer.spotify.com/terms).

Consequently, distinguish these proposed flows:

- Independent musical data plus feedback collected in an independent study is a
  distinct research route, subject to those sources' terms.
- Spotify-returned metadata, playback events and history retain their origin;
  renaming an SDK event "our skip signal" does not establish unrestricted use.
- A direct DQueue rating joined to Spotify identifiers/context is a mixed flow
  whose model inputs and provenance need concrete review. It is not automatically
  cleared because the user clicked the rating in DQueue.
- Forwarding a playback command and training on that command's context are
  separate operations.

These are boundaries to investigate, not a categorical conclusion that every
playlist manager is prohibited. No authorization or prohibition for the full
proposed mixed flow has been established in this project.

## Playback control is a separate technical gate

Spotify documents queue read/add operations, while its inspected player reference
does not expose an atomic replace/clear/arbitrary reorder operation for the native
queue. Add-to-queue requires Premium and warns about execution order with other
Player API calls. [Queue reference](https://developer.spotify.com/documentation/web-api/reference/get-queue),
[add-to-queue reference](https://developer.spotify.com/documentation/web-api/reference/add-to-queue).

Start/Resume Playback can accept a track-URI list or a context/offset, but that is
not a guarantee of interruption-free editing of an existing queue. Playlist output
and shorter scheduling horizons are other leads to evaluate; none has been
selected or tested here. [Playback reference](https://developer.spotify.com/documentation/web-api/reference/start-a-users-playback).

New projects cannot assume Audio Features/Audio Analysis access merely because
old examples use it. [Spotify's API change announcement](https://developer.spotify.com/blog/2024-11-27-changes-to-the-web-api).

## Accepted next milestone and recommended first evidence

The user accepted a small comparison with a written continue/change/stop decision,
emphasizing data as the main suspected barrier. The recommendation is to ground
that comparison in a representative one of the user's existing playlists:

1. Establish which recording identities and independently sourced descriptors
   are available, with provenance, confidence and missingness.
2. Separate musical representations from event/feedback inputs and document the
   permitted use being relied on for each prospective experiment.
3. Verify a playback-control path for ordinary play/resume, explicit skips, queued
   choices and changing the automatic remainder. Do not presume full queue ownership.
4. Compare a transparent ordering rule against relevant existing behavior before
   selecting ML. Include mood depletion into unused tracks, explicit redirects and
   missing-feature fallbacks.

This is a proposed investigation sequence, not implementation authorization or
evidence that coverage, access, improvement or permissions have been established.
