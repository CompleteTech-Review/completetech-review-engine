# Pod service account link corpus v1

`fixtures/evaluation/pod-account-corpus-v1/corpus.json` is a versioned,
fictional corpus for replaying `projectHelmRenderInventory` together with
`reviewHelmServiceAccountLinks`. The cases use caller-normalized resource
identities and workload references; they do not run Helm or contact a cluster.

The complete render case places several workloads in separate documents emitted
by one template. It checks a `runner` ServiceAccount rendered only in `green`
against workloads in `blue` and `green`, a valid external `remote` account,
workloads whose namespace defaults to `demo`, and a workload with no explicit
`serviceAccountName`. The corpus also distinguishes an omitted external account
inventory from an explicitly supplied inventory and replays incomplete and failed
renders independently. Both non-complete renders keep links unresolved, including
when an external identity is supplied.

Expected labels are independent of reviewer output and identify the diagnostic
code, workload identity, service account identity, template path and document
index. The replay matches each label one to one, so duplicate predictions count
as false positives and missed expected labels count as false negatives. The
negative control changes an otherwise correct code and must score one false
positive and one false negative. The current local corpus result is 7 true
positives, 0 false positives and 0 false negatives: precision 1.0 and recall 1.0
on seven expected labels. These are synthetic examples, not an approved floor or
release gate.

Replay from the repository root with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/pod-account-corpus.test.ts --maxWorkers=1
```

The projection and reviewer already provided the behaviors exercised here before
this corpus was added: chart and revision binding, document source coordinates,
namespace-aware rendered and external matches, unresolved status when external
inventory is absent, and unresolved links for incomplete or failed renders. This
change adds fixture coverage, exact-label scoring and the replay documentation.

External corpora, thresholds and release gates remain open for their owners; this
local synthetic result does not establish real-world coverage or an approved
quality target.
