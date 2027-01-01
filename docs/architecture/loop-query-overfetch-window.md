# Loop query overfetch windows

`compareLoopQueryOverfetchWindow` compares caller-normalized observations for a repeated bounded query and an explicit local slice. Callers provide stable function and operation identities, source locations, a returned-row bound (`exact`, `upper-bound`, or `unknown`), slice start and count, and repetition count for each complete snapshot.

For known row bounds, the analyzer computes discarded prefix rows as the lesser of returned rows and slice start. It computes suffix rows from the portion remaining after the start and requested slice count. Totals multiply each per-call amount by repetitions. Exact row inputs yield exact totals; upper-bound inputs yield upper-bound totals. Unknown row counts yield unknown per-call values and totals. If a product exceeds safe integer precision, totals are null and marked unknown.

Diagnostics compare matching stable operation identities and include both locations and both iteration counts, so changed windows and repetition counts remain visible. Missing or incomplete inventories produce inconclusive evidence. Inputs and conclusions are bounded offline and remain `model_inferred`; this analyzer does not inspect source, execute SQL, estimate latency, or infer database execution plans.
