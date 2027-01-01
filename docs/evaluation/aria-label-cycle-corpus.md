# AccessFirst ARIA label cycle corpus v1

The [cycle inspector](../architecture/aria-label-reference-cycles.md) already
groups overlapping cycles, isolates document and tree scopes, and excludes
self-references and ambiguous edges. This replay compares its output with
handwritten component labels for five synthetic PR snapshots in
[`corpus.json`](../../fixtures/evaluation/aria-label-cycle-corpus-v1/corpus.json).

| PR                 | Expected evidence                                                                                                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `linked-summary`   | The title and total each form a cycle with the caption. Together they count once. Help, tip and note form a second component. Pay and summary only feed into the cycles.                         |
| `shared-cards`     | In the cart, title and caption form one cycle in the root and another in the shadow tree. The receipt reuses both IDs without a cycle. Only the receipt defines the hint referenced by the cart. |
| `self-reference`   | Permitted self-references plus a one-way reference produce no multi-element cycle.                                                                                                               |
| `repaired-summary` | Removing the caption-to-title, total-to-caption and note-to-help references breaks every cycle while retaining all eight elements.                                                               |
| `unproven-links`   | A hint exists only in another tree, two captions share an ID and a dynamic document has an incomplete inventory. None proves a cycle.                                                            |

## Replay and scoring

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/aria-label-cycle-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

Within each PR, a match consumes one label for the document, tree scope and
complete ordered list of member locations, including columns. Each component
must have one `aria/labelledby-reference-cycle` observation at its first member.
A short witness may omit members of the larger component. All v1 witnesses fit
within the inspector's limit, so each must close. Every step must resolve to one
member at its exact location in that document and tree scope. Each destination
ID must appear as a whole token in the source's `aria-labelledby`, including the
return to the first member.

The local replay produced **4 true positives, 0 extras and 0 misses**.
Precision was 4/4 (1.00) and recall was 4/4 (1.00). The separate relationship
check matched two missing targets, one duplicate target and one unknown target.
These four references contribute to neither denominator. Replacing a component
with a duplicate, substituting an incoming node for a member, inventing a closing edge or
borrowing a same-ID step from another scope each produced one extra and one miss.

This measures static references in the supplied snapshots only. It makes no
computed-name or WCAG assessment. External corpus replay, an owner-approved
AccessFirst floor and a release gate remain outside this local evaluation.
