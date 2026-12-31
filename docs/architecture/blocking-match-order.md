# Blocking precision match ambiguity

`scoreEvaluationCase` matches findings to expected labels by the exact file,
line, title and severity tuple, with absent lines matching only absent lines.
Expected tuples remain unique, and repeated actual findings still use the
established one-to-one counting rule. When a tuple is expected and appears on
multiple actual findings with different blocking decisions, the scorer rejects
the case with `EvaluationScoreError`: encounter order would otherwise decide
which finding receives the single true-positive credit and could change
blocking precision. Groups with identical blocking decisions remain countable;
unmatched duplicate tuples cannot affect match credit and remain false
positives. Ambiguity is checked before any score object is returned, so
aggregation receives no partial metrics from the rejected case.

The exact label tuple and existing metric thresholds, blocking semantics and
publication rules are unchanged. This check only makes the already ambiguous
one-to-one match fail explicitly.
