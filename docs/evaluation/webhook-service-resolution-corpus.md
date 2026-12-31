# Helm webhook Service resolution corpus v1

`fixtures/evaluation/webhook-service-resolution-corpus-v1/corpus.json` is a
synthetic replay of normalized Helm render identities and webhook targets. It
projects each release with `projectHelmRenderInventory` and reviews both
ValidatingWebhookConfiguration and MutatingWebhookConfiguration targets with
`reviewHelmWebhookServiceLinks`. No Helm command, YAML parser, cluster, or live
service lookup is involved.

The first release resolves `admission-hook` in `team-a`. The next release moves
the same named Service to `team-b` and updates only webhook index 0 in the
validating configuration. The validating webhook still pointing at `team-a`
and the mutating webhook both resolve as absent, while the updated target
resolves to the rendered Service document. The updated release also includes a
known external Service, duplicate rendered identities, and a URL target. URLs
do not produce Service resolution labels.

Expected labels are separately stored in the corpus and include template path,
document index, webhook index, configuration identity, Service identity,
resolution code, and rendered Service source when uniquely resolved. A
one-to-one matcher scores the complete-render labels: 8 true positives, 0 false
positives, and 0 misses (fixture precision 1.0 and recall 1.0). Two additional
cases are tracked outside those denominators: a complete render with no
external inventory yields `unresolved`, and a failed render also yields
`unresolved` despite an explicitly empty external inventory. A scorer test
proves a missed label and a spurious label each fail their corresponding count.

These results measure only this small synthetic fixture. They do not set a
production threshold, establish external corpus performance, or validate the
runtime render and inventory provenance.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/webhook-service-resolution-corpus.test.ts --maxWorkers=1 --reporter=verbose
```
