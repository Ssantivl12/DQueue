# Remaining design interview questions

Recorded: 2026-11-16 (America/La_Paz).

The user explicitly resumed the interview and requested all remaining questions.
This is a consolidated questionnaire, including conditional branches; recommendations
are not accepted decisions. New answers may reveal further edge cases.
See [design notes](DESIGN-NOTES.md) for decisions already made. The protected
starting baseline and its protection remain unchanged.

## Success and pool boundaries

❓ **Q11 — Personal success:** Should the main success criterion be that you can
stay on your intended musical direction with fewer manual corrections, confirmed
by your own listening judgments?

➡️ Recommended: Yes. Measure both satisfaction and correction effort; fewer skips
alone is insufficient. Add two or three real bad-transition examples and your
preferred alternatives if you have them.

❓ **Q12 — Initial input:** Should the first usable workflow start from one
explicitly selected playlist, with combining playlists or Liked Songs left for a
later extension?

➡️ Recommended: Yes. This gives each session an unambiguous pool.

❓ **Q13 — Duplicates and versions:** Should repeated entries remain separate
occurrences, and live/remastered versions remain distinct, unless you explicitly
choose to remove duplicates before forming the pool?

➡️ Recommended: Yes. Do not silently merge or remove supplied entries.

❓ **Q14 — Skipped songs:** Should a skipped occurrence count as passed for this
run, remain in the pool/history, and avoid automatically returning during that run?

➡️ Recommended: Yes. Preserve membership without making the listener hear a
skipped occurrence again. An explicit replay remains a listener choice.

❓ **Q15 — End of the pool:** Should playback stop after one pass unless you
explicitly enable another pass?

➡️ Recommended: Yes. Avoid unexpected automatic repeats or outside recommendations.

## Starting context and listener control

❓ **Q16 — Manually queued songs:** Should songs you explicitly queue retain their
chosen order and play before automatically selected songs?

➡️ Recommended: Yes. Conflicting moods in those choices should not give the
sequencer permission to rearrange them.

❓ **Q17 — Outside additions:** Should you be allowed to manually queue a song
outside the original pool, treating that as an explicit addition and a possible
redirect, while automatic selection stays inside the resulting pool?

➡️ Recommended: Yes. User additions and automatic discovery are separate actions.

❓ **Q18 — No starting song:** Should the first experiment ask you to pick an
opening song when none is supplied, rather than claim to infer a reliable direction
without a starting signal?

➡️ Recommended: Yes for the experiment. A lower-friction default for daily use can
be designed after we understand what makes a useful opener.

❓ **Q19 — Strength of skips:** Should one skip be a weak redirect signal, with a
pattern of skips providing stronger evidence that the current direction is wrong?

➡️ Recommended: Yes. The exact threshold and response strength should be tested,
not assumed from an arbitrary skip count.

❓ **Q20 — Strength of explicit choices:** Should a manually selected replacement
or explicit direction request outweigh an inferred direction from earlier listening?

➡️ Recommended: Yes. Treat the chosen replacement as a stronger anchor without
assuming it represents a permanent preference.

❓ **Q21 — Intermediate adaptation:** Should the remaining order stay stable
between meaningful signals, then change enough to follow a redirect while leaving
the playing song, manually queued songs and completed history untouched?

➡️ Recommended: Yes. Begin responding at the next automatically chosen position;
avoid unnecessarily rearranging unrelated parts of the remainder. The precise
policy remains something to compare, not a selected algorithm.

❓ **Q22 — Explicit direction controls:** Should you have optional simple controls
for requests such as staying with the current direction or becoming calmer/more
energetic, instead of relying entirely on skips?

➡️ Recommended: Yes. They should be optional, and do not require a chat interface
or a particular model.

## Musical trade-offs and uncertainty

❓ **Q23 — Initial hard restrictions:** Should pool membership be the only hard
musical restriction in the first experiment, adding language-only or other filters
after checking that their labels are reliable?

➡️ Recommended: Yes. The previously accepted rule still applies: any chosen hard
restriction must visibly define the pool before sequencing. If a specific filter
is essential immediately, name it rather than accepting this recommendation.

❓ **Q24 — Missing metadata:** Should tracks with missing or uncertain musical
features remain eligible, with a transparent fallback rather than invented values
or silent removal?

➡️ Recommended: Yes. If a future mandatory filter cannot be verified, make that
uncertainty visible before finalizing the pool; do not claim verified compliance.

❓ **Q25 — No good fit:** If no remaining track fits the intended direction well,
should the system choose the best available option and make the limitation visible,
rather than silently drop songs or add outside tracks?

➡️ Recommended: Yes. A pool can lack the music needed for a smooth continuation.

❓ **Q26 — Diversity:** Should artist spacing and variety be soft preferences,
with following your intent taking priority over rigid diversity quotas?

➡️ Recommended: Yes. Repeated artists can be appropriate; unwanted monotony is
the behavior to evaluate.

## Feedback and evidence

❓ **Q27 — Explicit feedback:** Would you be willing to provide occasional,
optional ratings that distinguish liking a song from liking its placement after
the previous song?

➡️ Recommended: Yes, in a lightweight evaluation mode rather than after every song.

❓ **Q28 — Memory of redirects:** Should skips and mood redirects initially affect
the current session, with durable preference changes requiring explicit feedback
or a separately evaluated learning approach?

➡️ Recommended: Yes. A temporary intention should not automatically become a
permanent dislike or preference profile.

❓ **Q29 — Evaluation participation:** Should initial evaluation use you as the
first listener, comparing short sessions with hidden method labels where practical,
then involve other people if the personal results justify it?

➡️ Recommended: Yes. Keep personal findings and evidence about other listeners
separate; agree on thresholds before claiming success.

❓ **Q30 — Existing or simple solutions:** If an existing tool or simple heuristic
meets your need, should we accept that result and choose whether reproduction or
evaluation still provides the learning value you want?

➡️ Recommended: Yes. A worthwhile investigation does not require a complex model
or a separate daily-use application.

## Practical scope and next milestone

❓ **Q31 — Spotify blocked:** If a usable Spotify integration proves unavailable,
would you still want to complete an independent local study while recording that
the primary Spotify use case remains unmet?

➡️ Recommended: Yes for the investigation, with a bounded effort rather than
silently redefining the intended everyday tool as local-only.

❓ **Q32 — First interface:** Is a desktop/browser interface sufficient for the
first personally usable prototype, with mobile deferred?

➡️ Recommended: Yes, unless most intended listening requires phone control.
This is a product preference, not a selected technology or permission to build.

❓ **Q33 — Effort and spending:** Should we initially timebox feasibility to two
weeks at your available pace, using existing equipment and free resources?

➡️ Recommended: Yes as a starting proposal. State your realistic weekly hours and
any budget or deadline; adjust the timebox to fit them.

❓ **Q34 — Next deliverable:** Should the next milestone be a small comparison of
existing behavior, data coverage and a simple local sequencing approach, with a
written continue/change/stop decision before a larger application?

➡️ Recommended: Yes. It should test the practical gap, rather than just produce
a technical demonstration. Exact pool, study size and protocol depend on the
answers above and the available data.

## Answer status

The user has answered Q11–Q34. The questions/recommendations above are retained
as interview history; the following answers govern current interpretation.

| Question | User answer and current interpretation |
| --- | --- |
| Q11 | Yes: personal listening judgments and reduced correction effort. |
| Q12 | One playlist for now. |
| Q13 | Yes: preserve duplicate occurrences and distinct versions. |
| Q14 | Yes: a skipped occurrence is passed for this run without automatic return. |
| Q15 | Continue into suitable remaining moods when one mood's tracks run out. The response's "an nop" is ambiguous; final exhaustion of every occurrence remains unresolved. |
| Q16 | Manually queued songs are hints for reordering or a slight later change. This does not unambiguously confirm or reject pinning those entries in the user's chosen order. |
| Q17 | Yes: explicit outside additions can expand the pool. |
| Q18 | Replaces recommendation: KISS on every design; browse the playlist, select a song or resume paused playback. No mandatory opener prompt. |
| Q19 | Yes: individual skips are weaker evidence than a pattern; thresholds unselected. |
| Q20 | Yes for that session; explicit choices can also help evaluate whether matching works. This is not authorization to infer permanent preferences or factual musical labels. |
| Q21 | Yes: stable between meaningful signals; adapt the free remainder. Manual queue protection still needs clarification alongside Q16. |
| Q22 | Optional direction controls would be welcome, subject to KISS. Exact controls are unselected. |
| Q23 | Acknowledged the proposal but requested the meaning of "playlist membership." Explain it as the songs in the selected playlist; final understanding is not assumed from "Okay" alone. |
| Q24 | Yes: retain missing-feature tracks with fallback; learning useful labels from usage is a research interest. |
| Q25 | Yes: use the best available remaining fit and communicate limitations. |
| Q26 | Yes: diversity/artist spacing are soft preferences beneath intent. |
| Q27 | Yes: occasional separate song/placement feedback. |
| Q28 | Yes: redirects are session-local initially; durable learning is separate. |
| Q29 | Yes: personal comparisons first, then other listeners if justified. |
| Q30 | Completely: accept an existing/simple solution if it satisfies the need. |
| Q31 | Uncertain: Spotify contains the user's saved collection and is their only music-listening platform. A local-only product fallback is not accepted. |
| Q32 | API preferred; UI could be web/Android. React Native is a possible option, not a framework decision or a requirement to ship both clients. |
| Q33 | Prioritize defining the project well; do not impose the proposed timebox. No financial limit or unlimited budget was established. |
| Q34 | Completely: comparison milestone accepted; data is the main suspected barrier. Spotify is intended mainly for playlists/playback/control, with DQueue sequencing. Feasibility of musical data, interaction learning and control remains to be established. |

## Clarification of Q23

"Playlist membership" simply means which songs are in the playlist the listener
selected. For a playlist with 2,500 entries, those entries form the initial pool.
Sequencing changes their order; mood mismatch does not itself remove an entry.
An explicit outside addition can expand that pool, as already accepted in Q17.

A **mandatory musical filter** changes eligibility before the pool is finalized:
"English vocals only" excludes recordings whose vocal language fails that rule.
A **sequencing preference** changes order: "keep this energetic" favors fitting
tracks now, with other members remaining available for later transitions.

Q23 proposes starting without extra mandatory musical filters beyond choosing
the playlist. It does not remove the accepted rules about pool preservation,
skips, recording versions or user control. Adding a filter later would visibly
form a new pool, with unknown labels handled honestly. No new setup step is needed
unless the user actually requests a restriction.

Recommendation, still awaiting an answer: start with playlist membership and
soft musical preferences; add a mandatory filter only when a real need and
reliable labels justify it.

## Remaining narrow clarifications

❓ **Q35 — True end of a pass:** Should playback stop only when every eligible
occurrence has been played or explicitly skipped, while a depleted mood simply
leads to a suitable transition within the remaining pool?

➡️ Recommended: Yes. This is distinct from stopping when one mood runs out; do
not infer an automatic repeat/reset policy from Q15.

❓ **Q36 — Manual queue order:** Should explicitly queued songs play in the order
you chose, while their musical direction influences the automatic choices after
them?

➡️ Recommended: Yes. Reading a queued song as a hint does not require moving it.

Q23, Q35 and Q36 remain unanswered. This status does not settle the detailed
learning model, integration mechanism, study thresholds, or framework choices.

Latest clarification reply: "23. Okay but I didn't understood what do you mean
by playlist membership / 24. Okay / 25. Yes". The last assistant message asked
Q23, Q35 and Q36, so the latter two replies may use sequential numbering for
Q35/Q36, or may refer to the earlier Q24/Q25. That mapping remains tentative;
do not silently finalize end-of-pass or manual-order policy from it.
