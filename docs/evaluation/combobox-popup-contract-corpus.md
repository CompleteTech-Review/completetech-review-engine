# AccessFirst combobox popup contract corpus v1

The [eight fictional snapshots](../../fixtures/evaluation/combobox-popup-contract-corpus-v1/corpus.json)
exercise `inspectAriaComboboxPopupRoles` offline. Sector omits `aria-haspopup`
and defaults to `listbox`. Orbit declares `grid`. Swapping the popup roles
leaves both IDs and both `aria-controls` references intact but breaks both
contracts. Updating each declaration independently leaves one mismatch each time.
Updating both restores agreement.

The replay checks every result against its label. It pairs each
`aria/combobox-popup-role` observation with the mismatch at the owning combobox's
path, line and column. Each exact match consumes one label, including the case,
document, tree scope, target ID and location, popup source and both roles.

The run found **4 true positives, 0 extras and 0 misses** across five scored
snapshots, with precision **1.00** and recall **1.00**. Six references agreed.
Three unavailable references contributed neither findings nor clean matches.
They covered a collapsed widget with an unmounted popup, an expanded widget with
a missing target and a resolved popup in a dynamic document.

Changing one expected target ID in the swapped pair kept both rule locations
intact but produced one extra and one miss (precision and recall **0.50**).
Repeating one owner's observation in place of the other's gave the same scores.

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/combobox-popup-contract-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

These results measure only normalized static inputs. Browser behavior, source
extraction, the external corpus, an AccessFirst quality floor and release gates
remain outside this evaluation.
