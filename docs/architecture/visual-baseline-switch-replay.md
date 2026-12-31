# VisualGuard baseline switch replay

`visual-baseline-switch-replay.test.ts` exercises the artifact-pair assessor and the real
downstream snapshot matrix together. Both inventory passes use the same reviewed head and
expected variants. The desktop variant changes only its caller-selected baseline; the mobile
variant keeps its baseline and failed comparison fixed. The first desktop failure supports
both a shared finding and a desktop-only finding. On the second pass, an exact comparison to
the newly selected baseline passes, so the desktop-only finding returns to its original
`static_tool` level while the shared finding remains `test_reproduced` through the mobile
failure. The selected comparison still gives complete, available coverage.

The replay also assesses the changed selection before any new desktop comparison exists. The
desktop variant is then missing, collection completeness is false, and its old failure no
longer supports the desktop-only fingerprint. The unchanged mobile result can still support
the shared finding. Additional cases cover an exact failed pair without fingerprints, a new
pass, reversed pairs, stale candidates, conflicting outcomes and reordered inventories.
Assertions compare variant coverage, finding evidence levels, availability and completeness.

This is an offline contract test for normalized inputs. It does not establish artifact
provenance, finding correlation truth, caller authorization or live CI integration. The
caller continues to own those responsibilities and selects the baseline for each variant.
