# Offline clone-block correlation

`correlateCloneBlocks` accepts caller-normalized jscpd pairs, changed head lines,
separate trusted tool provenance, and a trusted origin. Each pair has `first` and
`second` blocks with a repository-relative POSIX `path` and positive, safe integer
inclusive `start` and `end` lines. A single leading `./` is normalized; absolute,
traversing and unsafe paths are rejected. The caller must normalize the tool's
format and coordinates, bind both blocks and changed lines to the same reviewed
head, and authenticate the tool identity, version, tier and origin. Report fields
cannot supply those claims. Only Tier 0 jscpd provenance is accepted.

The helper indexes changes using `changed-lines.ts` and tests whole block ranges,
including overlaps strictly inside a block. A diagnostic retains both paths and
ranges and marks each side that overlaps. Pairs without changed lines are omitted;
an empty result does not establish that a complete scan ran or that the repository
has no duplication. Blocks are ordered by path and coordinates, mirrored and
identical pairs collapse, and diagnostics are sorted by those coordinates. Same-file
copies remain distinct when their ranges differ. No source snippets or arbitrary
report metadata are returned. The helper applies no duplication threshold: the
caller supplies pairs selected by the tool's configuration.

At most 2,000 pairs are accepted; paths and changed lines use the existing bounded
validators. Invalid input, provenance, changes, or excessive pair counts fail with
fixed normalization error reasons. The result's fixed diagnostic code is
`duplicate-block`. Trusted `executed` origin permits `static_tool` evidence;
`caller_claimed` and `model_inferred` remain `model_inferred`. This is a ceiling,
not authentication or a finding decision. No input object is modified.

The existing rubric already caps duplication at `static_tool`, and the existing
changed-line index validates and merges head ranges. This internal helper is not
exported through the package entry point or connected to execution, ingestion,
manifests, UI, or live services. It does not run jscpd, validate raw jscpd reports,
choose versions or configuration, or verify producer claims. Owners must supply and
verify those integrations and review the interpretation of the unavailable original
specification. No tests, drills, or load tests are implied by this evidence.
