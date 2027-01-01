# Issue graph page collector

`scripts/reconciler_graph_pages.py` supplies the offline collection step before
`compare_issue_graph` in `scripts/reconciler_graph_drift.py`. It accepts
injected local readers for repository issue pages and each issue's `blocked_by`
pages, validates scope and pagination independently per collection, enforces
bounded reads, assembles the existing `compare_issue_graph` capture shape, and
reuses `compare_issue_graph` for all drift decisions.

This module is strictly offline and read-only: it performs no GitHub API calls,
writes no labels or comments, performs no repairs, makes no changes to manifest
acceptance, and never copies issue bodies or raw exception messages into
diagnostics.

## Reader contract

### `collect_issue_graph_pages(issue_reader, blocked_by_reader, *, repository, observation_id, max_pages=50, max_issues=500, max_blocked_by=500)`

Caller-supplied arguments:

- `issue_reader(cursor)`: callable receiving `None` for the first repository
  issue page and the previous page's `end_cursor` for each subsequent page.
- `blocked_by_reader(issue_number, cursor)`: callable receiving a positive
  integer `issue_number` and `None` for that issue's first `blocked_by` page
  (then the previous page's `end_cursor` for each subsequent page).
- `repository` and `observation_id`: nonempty strings binding every page (and
  any issue-level scope fields) to one repository and observation snapshot.
- `max_pages`: positive integer (`bool` rejected) bounding the **total**
  number of pages read across repository issue pages and all nested `blocked_by`
  pages combined.
- `max_issues`: positive integer (`bool` rejected) bounding total issues
  collected.
- `max_blocked_by`: positive integer (`bool` rejected) bounding total
  `blocked_by` relationship entries collected across the capture.

Repository issue page shape:

- `repository`: exact match to `repository`
- `observation_id`: exact match to `observation_id`
- `issues`: list of issue mappings containing a positive integer `number`;
  optional `repository` / `observation_id` (must match scope when present);
  optional `body` (`str` or `None`, preserved only for `compare_issue_graph`
  marker parsing); optional `parent` (`None`, positive integer, or
  `{ "number": N, "repository": "org/repo" }`); and optional
  `parent_complete` / `parent_page_info` (preserved verbatim when present,
  omitted when absent so `compare_issue_graph` can surface `field_omitted`).
- `has_next_page`: boolean
- `end_cursor`: nonempty string when `has_next_page` is `True`; string or `None`
  when `has_next_page` is `False`
- `start_cursor` (optional): when present, must equal the requested cursor

Nested `blocked_by` page shape:

- `repository`: exact match to `repository`
- `observation_id`: exact match to `observation_id`
- `issue_number`: exact integer match to the requested `issue_number` (`bool`
  rejected)
- `blocked_by`: list of targets (positive integer or
  `{ "number": N, "repository": "org/repo" }`)
- `has_next_page`: boolean
- `end_cursor`: nonempty string when `has_next_page` is `True`; string or `None`
  when `has_next_page` is `False`
- `start_cursor` (optional): when present, must equal the requested cursor

Each collection tracks its own `seen_cursors` set independently. Separate
issues (and the repository issue page collection) may therefore reuse identical
cursor strings, while repeating a cursor within the **same** collection stops
with `cursor_loop`.

### `collect_and_compare_issue_graph(manifest, issue_reader, blocked_by_reader, *, repository, observation_id, max_pages=50, max_issues=500, max_blocked_by=500)`

Calls `collect_issue_graph_pages` and always passes the resulting capture to
`compare_issue_graph(manifest, capture)`. When collection stops early,
`capture["complete"]` is `False`, `capture["page_info"]["has_next_page"]` is
`True`, and any interrupted issue carries `blocked_by_complete: False` and
`blocked_by_page_info: {"has_next_page": True}`. Because
`compare_issue_graph` refuses to report `verified` or missing edges whenever
reads are incomplete, verification is refused and no missing dependency or
hierarchy edge is emitted.

## Failure reasons

On any failure or budget exhaustion, collection stops without appending the
invalid page or target, sets `complete: False`, records
`failure: {"scope", "reason", "issue"}`, and never copies issue bodies or
exception text:

- `issue_reader_error` / `blocked_by_reader_error`: an injected reader raised
  an exception
- `invalid_page` / `invalid_blocked_by_page`: page is not a mapping or its list
  field (`issues` / `blocked_by`) is not a list
- `repository_mismatch`: page or issue `repository` does not match caller scope
- `observation_mismatch`: page or issue `observation_id` does not match caller
  scope
- `issue_identity_mismatch`: nested `blocked_by` page `issue_number` does not
  match the requested issue
- `cursor_mismatch`: optional `start_cursor` does not match the requested cursor
- `cursor_loop`: `end_cursor` repeats a cursor already seen in the same
  collection while `has_next_page` is `True`
- `invalid_page_info`: missing/non-boolean `has_next_page` or invalid
  `end_cursor`
- `invalid_issue` / `invalid_parent` / `invalid_blocked_by_target`: malformed
  issue node or relationship target
- `page_limit_exceeded`: total pages read would exceed `max_pages`
- `issue_limit_exceeded`: adding a page would exceed `max_issues`
- `blocked_by_limit_exceeded`: adding a `blocked_by` page would exceed
  `max_blocked_by`

## Offline tests

```bash
python3 -B -m unittest scripts/tests/test_reconciler_graph_pages.py
```

The tests cover multi-page verification, a dependency found only on the last
page, a reversed dependency edge reported as drift by `compare_issue_graph`,
independent cursor tracking when separate issues reuse cursor text, repeated
cursor loops, mismatched issue identity and scope, interrupted nested reads
that cannot establish a missing dependency, exhausted page budget, direct
compatibility with `compare_issue_graph`, deep-copy isolation, and caller
argument validation.

## Limits

- Offline only: consumes already-normalized page mappings from injected local
  readers.
- Does not register or authenticate a GitHub App, call GitHub REST or GraphQL
  APIs, prove live server-side snapshot isolation across paginated reads, label
  issues with `triage:reconcile`, post comments, or repair relationships.
- Live qualification remains open under `#744` and `#864` (blocked by `#243`).
