# DQueue

DQueue concerns the playback order of songs selected by a listener.

## Language

**Candidate pool**:
A listener-chosen collection of song occurrences available for sequencing.
Membership does not by itself specify playback order.
_Avoid_: Recommendation catalog, playback queue

**Pool membership**:
Which song occurrences belong to the listener's chosen collection, independently
of their playback order or whether they have already been played or skipped.
_Avoid_: Subscription membership

**Song occurrence**:
One entry in the candidate pool; repeated entries are distinct occurrences even
when they refer to the same recording.

**Sequencing**:
Choosing the playback order of the songs in the candidate pool while preserving
its membership and leaving the recordings themselves unchanged.
_Avoid_: Song discovery, DJ mixing

**Sequence**:
An ordered arrangement of all members of the candidate pool.

**Listening intent**:
The musical direction the listener wants a session to follow, including
maintaining or deliberately changing its perceived mood.
_Avoid_: Detected emotional state

**Starting context**:
The initial musical direction established by the listener's opening song or
initially queued songs.

**Redirect signal**:
A listener action, such as skipping or manually choosing another song, that may
indicate a change in listening intent.
_Avoid_: Dislike label

**Skip**:
A choice to pass the current occurrence now. The reason and the desired
direction remain unknown unless the listener supplies more context.
_Avoid_: Rejection of the recording

**Playback pass**:
A traversal of the candidate pool in which an occurrence can be pending or
passed. An occurrence explicitly skipped by the listener is passed for that
traversal, without being deleted from the pool.

**Preference feedback**:
A listener's judgment about a song or its placement in a particular context.
It is distinct from a factual musical attribute of the recording.

**Personal label**:
A listener's own description of how a particular recording sounds or feels
to them, which they can refine as they listen.
_Avoid_: Classifier prediction, universal mood

**Placement judgment**:
The listener's assessment of whether a song fit at a particular point in a
listening session, given what came before and the direction they wanted.
_Avoid_: Song rating, skip

**Musical similarity**:
How closely two songs resemble each other on comparable musical attributes,
including the listener's interpretation. The comparison works in both directions.
_Avoid_: Probability of liking the next song

**Transition preference**:
Evidence that the listener tends to welcome or avoid a particular change
from one song to another in a given musical direction. The reverse change
may have a different effect.

**Listening context**:
Circumstances observable during a session, such as the time of day or the
previous choice, that may help interpret what fits at that moment.
_Avoid_: Certainty about the listener's mood

**Personal occasion**:
A setting or atmosphere in which the listener feels a recording belongs.
A recording can fit several occasions. Recordings with similar intensity
can belong to different occasions.
_Example_: A Latin dance night, a road trip or an evening of focused work.

**Playback source**:
Where a particular occurrence can be played, such as a local audio file or
a Spotify device. Two occurrences of the same recording can have different
playback sources.
