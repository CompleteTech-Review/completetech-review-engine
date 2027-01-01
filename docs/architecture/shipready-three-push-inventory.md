# ShipReady three-push inventory corpus

`shipready-three-push-inventory.test.ts` exercises the existing
`compareRequiredChecksAcrossHeads` helper with synthetic rule and check readers.
It does not change the helper, make a merge decision, configure a branch, call a
live service, or assign public check names.

The three labeled endpoints cover `ready` → `pending` → `blocked`. A stable
requirement passes, becomes pending, and then fails. The `release-gate` context
is required on the first push, disappears on the middle push, and returns on the
last push with a different integration and ruleset identity. The
`documentation` requirement has multiplicity two, then one, then two.

For the first-to-middle, middle-to-last, and first-to-last comparisons, the test
independently rebuilds each endpoint as a multiset. The before side combines
`unchanged`, the before status from `changed`, and `retired`; the after side
combines `unchanged`, the after status from `changed`, and `newlyRequired`.
Comparing identity and status counts against the labeled endpoint catches both
lost duplicate entries and incorrect pairing across integration or ruleset
changes.

The incomplete-read case marks the middle rules read incomplete. Comparisons
touching that push are withheld with `unknown_assessment`; the first-to-last
comparison remains available and is reconstructed against both endpoint labels.
All evidence is local and synthetic. This corpus does not establish live reader
authorization, atomicity, branch protection, or a merge verdict.
