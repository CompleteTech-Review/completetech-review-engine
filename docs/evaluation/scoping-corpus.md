# Synthetic scoping corpus v1

`fixtures/evaluation/scoping-v1/corpus.json` is independently authored fictional
interview data. No actual interviews, customer data, external transcripts or model
outputs were used. The browser portal, partner API and records service are distinct
project shapes grounded respectively in the frontend-forge, api-shield and
data-steward interview rubrics at version 0.1.0. Questions are adapted from those
rubrics; later turns make the fictional decisions and clarify conflicts.

Each answer has a stable ID local to its case and stays in interview order. Each
requirement has a stable ID, a decided status and references the supporting answer
IDs in that same case. Contradictions identify the conflicting answer IDs and a
separate answer resolving the conflict. Case IDs are stable across loads. Preserve
identifiers and the meaning of existing labels when extending this version; make a
new corpus version for incompatible changes.

`loadScopingCorpus(path)` reads one local JSON file, bounds its size and collection
sizes, validates identifiers and references, and sorts cases by ID. `loadScopingCase`
validates the entire corpus before extracting one case. This loader is separate from
the code-review corpus. The file is intended to be a trusted local fixture, not an
interface for remote or concurrently modified files.

A future scorer can feed only the interview answers to a scoping system, then compare
its decided requirements against the labeled requirements and supporting answers.
It can independently check whether each stated contradiction was identified and
whether the eventual decision matches its resolution, rather than treating every
historical answer as a final decision. Matching policy, coverage metrics, thresholds,
model calls and evaluation gates are future work; loading these examples does not
measure planner quality or prove verification or approval behavior.
