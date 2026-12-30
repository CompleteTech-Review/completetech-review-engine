# Planning view page collector

`scripts/planning_view_pages.py` supplies the offline collection step for
`compare_views` from `scripts/planning_view_drift.py`. It accepts an injected
local page reader bound to a caller-supplied `project_id` and `observation_id`,
validates every page before advancing, and invokes `compare_views` only when
completeness is justified.

This module performs no GitHub access, label writes, view repairs, or manifest
changes.

## Contract

### `collect_view_pages(reader, *, project_id, observation_id, max_pages=50, max_views=500)`

The caller supplies:

- `reader(cursor)`: callable receiving `None` for the first page and the
  previous page's `end_cursor` for each following page.
- `project_id` and `observation_id`: nonempty strings binding every page to one
  target Project and one observation snapshot.
- `max_pages` and `max_views`: positive integer bounds (`bool` is rejected).

Each normalized page mapping must provide:

- `project_id`: exact match to the caller-supplied `project_id`
- `observation_id`: exact match to the caller-supplied `observation_id`
- `views`: list of normalized view mappings with nonempty string `name` values
- `has_next_page`: boolean
- `end_cursor`: nonempty string when `has_next_page` is `True`; string or `None`
  when `has_next_page` is `False`
- `start_cursor` (optional): when present, must equal the cursor passed to
  `reader` for that page

Observable view settings (`layout`, `filter`, `group_by`, `vertical_group_by`,
`sort_by`, `visible_fields`) are validated as JSON values (finite numbers,
string keys, no cycles, bounded depth) and deep-copied verbatim. Key order, list
order, and explicit `null` values are preserved; omitted keys are never filled
in.

### `collect_and_compare_views(registry, reader, *, project_id, observation_id, max_pages=50, max_views=500)`

Calls `collect_view_pages` and hands the assembled inventory to
`compare_views(registry, inventory)` **only** when `inventory['complete']` is
`True`. When collection fails or stops early, `compare_views` is not called
and the function returns `status: 'unverified'` with the bounded failure
`reason`.

## Failure reasons

A failed or inconsistent read never yields `verified`:

- `reader_error`: the injected reader raised an exception (raw message text is
  not copied into the result)
- `invalid_page`: page is not a mapping or `views` is not a list
- `project_mismatch`: a page belongs to a different Project (its views are not
  appended)
- `observation_mismatch`: a page belongs to a different observation snapshot
- `cursor_mismatch`: optional `start_cursor` does not match the requested cursor
- `cursor_loop`: `end_cursor` repeats a previously seen cursor while
  `has_next_page` is `True`
- `invalid_page_info`: missing/non-boolean `has_next_page`, missing/invalid
  `end_cursor` when more pages remain, or non-string `end_cursor` on the final
  page
- `invalid_view`: view entry is not a mapping or lacks a nonempty string `name`
- `invalid_view_setting`: an observable setting fails JSON value/depth/finiteness
  validation
- `page_limit_exceeded`: `has_next_page` remained `True` after reading
  `max_pages`
- `item_limit_exceeded`: adding a page would exceed `max_views`

## Offline tests

Run the unittest suite covering `planning/views.yaml`:

```bash
python3 -B -m unittest scripts/tests/test_planning_view_pages.py
```

The suite covers multi-page verification, a final-page setting difference,
missing (unobserved) settings, explicit nulls, setting order preservation,
duplicate view names across pages, cursor loops, foreign Project rejection,
observation mismatch, `start_cursor` mismatch, invalid pagination metadata,
page and item limits, reader exceptions, invalid shapes, and deep-copy
isolation.

## Limits

- This module is offline only and consumes already-normalized page mappings from
  an injected local reader.
- It does not register or authenticate a GitHub App, call GitHub REST or
  GraphQL APIs, prove live server-side snapshot isolation across paginated
  responses, or publish snapshots or `triage:reconcile` reports.
- Live qualification against a disposable repository and Project v2 remains open
  under `#864` (blocked by `#243` and `#744`).
