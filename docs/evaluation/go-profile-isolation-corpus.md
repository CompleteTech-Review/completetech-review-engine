# Go build profile isolation corpus v1

`go-profile-isolation-corpus-v1` replays synthetic decoded Go package inventories through `compareGoBuildProfileCycles`. The seeded defect is a new `example/a` ↔ `example/b` cycle in `linux/amd64` with the `fast` tag. A `darwin/arm64` profile supplies the complementary one-way edge; combining those inventories would create a false cycle. The replay also covers a corrected cycle revision, a clean profile paired across tag permutations, a conflicting duplicate, and a missing counterpart.

Scoring compares each cycle's status, sorted member set, witness, and normalized OS, architecture, and sorted tags. Labels are consumed one to one. The corpus result is 1 true positive, 0 extras, and 0 misses: local precision 1.0 and recall 1.0. A deliberately wrong OS attribution scores 0 true positives, 1 extra, and 1 miss, demonstrating that profile identity is part of the label. Conflicting duplicates and missing counterparts remain listed as unresolved and are excluded from the measured cycle score.

This is a local synthetic replay only. It does not run `go list`, inspect source files, validate real platform selection, or measure the external evaluation repository. No release floor or regression threshold is set here; the owner decision recorded by issue #805 remains open.
