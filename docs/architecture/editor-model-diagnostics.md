# Model diagnostics in the JSON workflow editor

The dashboard already posts the parsed draft to `POST /workflow-versions/validate`
and shows inline policy errors. The preview now explains model denials using the
same response, after the existing session checks. It makes no catalog request.

## Matching a denial

For a graph that passed validation, the editor lists each `model_turn` in draft
order with its node ID, provider, model and revision. Only
`model_turn_unavailable` at exactly `["nodes", "2", "config"]` (for example,
the third node in the full array) marks that selection **Blocked**. The index
must match the decimal string of an actual model turn. Names, messages and
positions in a filtered list cannot identify the target. The linter retains
every issue, including malformed paths, unrelated errors and document failures.

The keyboard-accessible **Edit model** button describes the block with the
server's reason. It focuses the textarea and selects the reported config object
in the original JSON, preserving whitespace and the draft itself. The editor
uses JSON syntax offsets and follows the same last-key behavior as `JSON.parse`.
Edits, draft replacement and revalidation clear the previous results. A response
must still belong to the current request, with a visible page and unexpired
access, before it can update the editor.

## Evidence and limits

The [validation API](workflow-model-availability.md) can report missing pins
when it has a complete inventory. An empty inventory denies every pin. An
absent inventory and a complete inventory containing every pin can produce the
same response. A pin without a matching denial therefore stays **Unverified**,
even when graph checks pass or another pin is blocked. Tier and independence
errors remain separate.

The focused web tests use synthetic sessions and validation responses in local
fixtures. They exercise focus and selection in jsdom. They do not verify a live
tenant inventory, a browser with assistive technology or production enforcement.
The editor still accepts JSON for repair and cannot approve models or activate
workflows. The owner must confirm the trusted eligibility source and enforcement
before live selection, and the design owner must review the interaction. The
visual builder stays unmounted. Reverting the editor change restores the generic
linter and preview without an API or storage change.
