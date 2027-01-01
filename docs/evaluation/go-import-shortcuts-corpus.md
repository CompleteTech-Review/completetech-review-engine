# Go import shortcuts corpus v1

This four PR synthetic corpus exercises the internal
`detectGoImportPathShortening` entry point against complete base and head Go
import graphs. It includes two hand-labeled shortening defects (a direct
dependency bypassing an intermediate package and a direct edge across a diamond
with equal shortest prior routes) and two clean cases (new reachability with no
prior path, and unchanged distances with multiple alternatives). The diamond
case reverses package, import and scope order to check deterministic witness
selection. Every expected result includes the full status, profile, edge,
shortest witness, hop count, intermediates and truncation value.

From the repository root with Node 24 and pnpm, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/go-import-shortcuts-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The focused replay checks the exact four case IDs and full expected result for
each PR. It scores exact shortening records one to one across the cases: 2 true
positives, 0 false positives and 0 misses (precision 1.00, recall 1.00). Adding
a duplicate finding changes precision to 0.67 while recall stays 1.00; dropping
one true finding changes recall to 0.50 while precision stays 1.00. This follows
the local exact-label and perturbation pattern in the AccessFirst mapping
baseline corpus.

These measurements cover only four synthetic graph pairs and the detector's
static input contract. They do not run `go list`, verify module provenance,
represent external PRs or establish an owner-set quality floor or regression
gate. External evaluation, production behavior and owner-set floors remain
unchanged.
