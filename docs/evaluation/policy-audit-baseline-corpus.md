# PolicyAudit license normalization baseline corpus v1

The three fictional snapshots in `fixtures/evaluation/policy-audit-baseline-v1/`
exercise the offline license observation helper with explicit known identifier sets.
The seeded head includes a compound expression, an unfamiliar exception, an unknown
license and unsupported syntax. Its corrected revision resolves those observations.
The clean head includes two revisions of one package and valid expressions with
different groupings. Literal labels attribute each diagnostic to its observation,
package name and version, code, and identifier when one is present.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/policy-audit-baseline-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The test runs `normalizeLicenseObservations`, matches every labeled diagnostic once,
rejects missing or unexpected case files, and fails on extra diagnostics or missed
labels. A changed identifier label is checked to produce one extra and one miss.
The measured corpus result is 3 true positives, 0 extras and 0 misses: precision
1.00 and recall 1.00. The clean and corrected heads have no diagnostics.

These counts measure agreement on a small synthetic set, not real-world accuracy.
The helper recognizes a bounded expression subset and does not establish license
validity, compliance, compatibility, or a preferred license. The corpus does not
evaluate PolicyAudit as an agent, scanner execution, provenance verification,
production policy, companion repositories, live services, or a quality floor. Those
integration and owner decisions remain open; this baseline does not set a CI gate.
