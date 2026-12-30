# Offline clone pair divergence

`compareClonePairDivergence` compares already observed base-side clone pairs with caller-supplied mappings for each distinct base occurrence into head coordinates. Mappings must cover every occurrence in the base pairs exactly once; they must not reuse a head occurrence or overlap head line ranges. Missing mappings return an incomplete result, while ambiguous mappings suppress all findings.

The caller also supplies changed-line observations for the head revision and marks whether they are complete. Incomplete observations suppress comparison. A pair is reported only when exactly one mapped head span overlaps an observed changed line. Changes outside both spans and changes overlapping both spans do not produce a divergence. Results retain the original canonical base pair and both mapped head locations, including which occurrence overlapped changes.

The adapter does not match occurrences, infer moves, run jscpd, or establish completeness claims. A missing head clone observation is not evidence that a copy was fixed; caller mappings connect occurrences independently of clone detection at head. Evidence is capped at `static_tool`, and the result describes overlap with supplied changed lines rather than proving semantic edits or copy equivalence. Use synthetic inputs in tests; no scanner invocation is needed.
