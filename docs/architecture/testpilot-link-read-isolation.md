# TestPilot link read isolation

[Current-head check links](current-testpilot-links.md) use the same identity
check before and after evidence collection and once more after link collection.
Each observation reads the installation ID, repository ID and name, pull request
number and head SHA once, then validates and compares those values with the
original request. A changed identity, moved head, malformed observation or
failed read withholds all evidence. If either of the first two checks fails,
the worker skips the link reader.

Each call keeps its own expected identity. The link reader receives a separate
copy, so changing its request cannot change which pull request or head passes
the final check. When the reader returns, the worker copies the link binding,
array and rows before starting the last read. A reader can then reuse those
objects for a second head without changing the first call's attribution.

The reader should return plain, cloneable data. If reading or copying links
fails, the worker still checks the head. On a matching head, independent
coverage and check inventory remain usable, with `links_unavailable` and empty
per-range check lists. A stale link binding stays stale even if the reader
corrects it during that last read. [Attribution](testpilot-check-attribution.md)
still requires explicit test, run and app IDs. Two apps can use the same check
name without sharing a conclusion. Evidence stays `model_inferred`.

## Limits

The copy preserves what the worker sees when it resumes after the link read.
It cannot recover earlier values, authenticate the reader or prove the links
are complete. The three observations can miss a push followed by a return to
the original SHA, or a push after the last read. Callers must authorize the
sources and verify the live pull request and head again before publishing or
acting on the evidence. The offline tests exercise local readers only.
