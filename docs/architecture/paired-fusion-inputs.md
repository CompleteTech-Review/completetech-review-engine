# Paired fusion input provenance

`paired-fusion-inputs.ts` is an internal offline adapter for independently supplied dedicated and fused fixture records. Each record carries its corpus revision, existing fusion run data, and a case ID to input digest binding. The adapter requires a nonempty revision and exactly one nonempty digest binding for every run case, with no duplicate bindings. Missing or malformed evidence returns `unavailable`; differing revisions, case sets, or digests also return `unavailable`.

Only matching records are passed to `compareFusionQuality`. The existing scorer remains responsible for validating run membership, completion, findings, ownership, and the caller supplied nonnegative safe integer tolerance. Its comparison result is returned unchanged, including reassigned findings and inclusive lost-plus-extra tolerance behavior.

Synthetic tests cover changed input under identical case IDs, reordered records, missing and duplicate bindings, changed corpus revision, reassigned findings, and the caller supplied tolerance boundary. This adapter does not establish that a corpus or digest is authentic, run a vendor or live model, choose a threshold, or make a release decision. Approved corpus inputs, tolerance, paired execution, and release decisions remain with their respective owners.
