# REUSE copyright holder loss evaluation

The offline comparator evaluates normalized, versioned REUSE observations. A witness identifies a retained file and an opaque caller-assigned holder ID that disappears while another holder remains. It separately reports removal of the full notice and changes to a retained holder's year range. Source locations are carried as metadata; holder names and raw notices are not accepted into output.

Replay the local fixture and exact-witness score with:

```sh
pnpm --filter @ctr/evidence exec vitest run test/reuse-copyright-holder-loss.test.ts --maxWorkers=1
```

The fixture has independent clean, defect, and unknown labels. Complete labels score precision 1.00 (2/2 exact witnesses) and recall 1.00 (2/2); the incomplete case remains unknown and is excluded from both denominators. The suite also covers repeated declarations for one holder, identical IDs on separate files, source location changes, caller-claimed provenance, invalid versions and bounded output.

Limits: this is a local synthetic replay, not an external evaluation or live REUSE run. Holder IDs and normalized year ranges are caller supplied and their identity mapping, source accuracy, and completeness are not independently verified. The result describes metadata differences only and makes no legal determination. No external evaluation, release floor, runtime export, or tool execution is included.
