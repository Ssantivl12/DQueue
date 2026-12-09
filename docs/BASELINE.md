# DQueue: starting project baseline

Recorded: 2026-11-16 (America/La_Paz)

This document preserves the starting intent before the design interview. It is
not an approved architecture, implementation plan, or validated feasibility study.
Later decisions belong in separate documents unless the user explicitly orders a
change to this baseline.

## Source and attribution

The supplied conversation is preserved verbatim in
[the source transcript](baseline/source-conversation.txt). It mixes the user's
statements with a previous assistant's advice. Advice in that transcript does not
become an accepted requirement simply because it appears there.

The current request adds two explicit requirements: document the starting
baseline and require the user's explicit instruction before modifying it.

## User-stated motivation

- Spotify's queue decisions are a source of personal dissatisfaction.
- The user wants to pursue this music project and critically examine the vision.
- The project should provide room for sustained technical exploration and become
  meaningful portfolio evidence, beyond a quickly assembled demonstration.
- The user had not investigated the data sources suggested in the conversation.

## Starting project state

The DQueue workspace was empty when inspected. There was no implementation,
dataset, experiment result, project documentation, or Git repository. Nothing in
the supplied material demonstrates an improvement in listening experience yet.

## Suggestions available for discussion

The previous assistant suggested investigating musical sequencing, metadata
coverage, recording matching, context, coherence versus diversity, and empirical
evaluation. It also suggested specific data providers, models, a 100-track
coverage experiment, comparator algorithms, and a standalone core with optional
Spotify integration.

These are candidate directions. The user has not accepted them as project scope,
selected dependencies, required experiments, or architectural decisions.

The transcript's claims about datasets, research, API capabilities, licensing,
policies, and hiring trends have not been independently verified in this project.
They are historical context and research leads, not established facts to use as
the basis for implementation decisions.

## Decisions still open at the start

- The concrete listening problem and the first observable improvement.
- Whether to sequence a chosen song pool, discover songs, or combine both.
- Whether working with the user's Spotify library is essential to initial success.
- The relative priority of daily usefulness, investigation, and portfolio value.
- What musical coherence means to the listener, including acceptable diversity.
- Data availability, recording identity, provenance, and missing-data behavior.
- Evaluation methods, comparison approaches, and criteria for continuing.
- Implementation scope, technologies, models, and integrations.

## Reading this baseline

The **project baseline** is this preserved starting record. An **evaluation
baseline** would be a comparison approach used in an experiment. Recording the
former does not select the latter.

New interview answers and findings can refine the project in separate records
without rewriting what was known or requested at the start.
