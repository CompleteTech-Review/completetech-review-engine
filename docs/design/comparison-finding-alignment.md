# Finding identity in the comparison preview

The [comparison view](../architecture/preview-comparison.md) and
[offline Markdown renderer](../evaluation/comparison-markdown-preview.md)
already showed overlaps, disagreements and separate policy decisions for
fictional assessments. Both used the first finding with a given ID. If an
assessment repeated an ID, changing the input order could change the vote,
reason and evidence shown to the reader.

## Matching and ordering

Both renderers now use [alignFindings](../../apps/web/app/dashboard-preview/comparison/alignment.ts).
It pairs findings by exact raw ID, with one slot per assessment. Equal titles
under different IDs stay separate. An ID appearing once on each side is an
overlap. Both votes and reasons remain visible, and different votes mark a
disagreement. A missing finding in a running assessment can still arrive.

A second occurrence within either assessment makes the entire comparison
unavailable, even if the copies agree. The helper returns a fixed message
without any rows. Neither renderer displays supplied values or links in this
state. Two empty lists still produce “No findings reported.”

The view follows the first assessment's order, then appends new IDs from the
second. Markdown sorts a copy of the rows by raw ID in UTF-16 code unit order
before sanitizing each displayed value. Two IDs that differ only by surrounding
spaces can produce identical labels. They retain separate rows and votes.

## Evidence and scope

The view keeps the fixture's verifier links. Markdown reports only whether
evidence is present. The preview remains offline with no downloads or posting.
The owner must approve live authorization and verifier visibility for #838
and disclosure and sanitization for real exports for #885.

The [paired tests](../../apps/web/test/comparison-finding-alignment.test.tsx)
render the same fixtures in both formats, reverse duplicate findings on each
side and check that neither renderer mutates the input. Reverting the web
change restores first-match behavior. No data migration is involved.
