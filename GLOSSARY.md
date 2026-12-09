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

**Playback pass**:
A traversal of the candidate pool in which an occurrence can be pending or
passed. An occurrence explicitly skipped by the listener is passed for that
traversal, without being deleted from the pool.

**Preference feedback**:
A listener's judgment about a song or its placement in a particular context.
It is distinct from a factual musical attribute of the recording.
