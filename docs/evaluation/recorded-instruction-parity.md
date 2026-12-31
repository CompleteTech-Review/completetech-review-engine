# Recorded instruction assessment parity

Recorded replay requires the mock result and dry publication to either both omit
`instructionAssessment` or carry matching metadata. The producer, source kind,
file, version and reviewed head must match the fixed mock producer contract, and
finding IDs must match in order with their multiplicity preserved. Each assessed
ID must refer to an occurrence in the mock result before replay uses those IDs
to exclude findings from the noise budget. A mismatch rejects the recorded input
before replay returns scored results or aggregate metrics.

This check protects recorded scoring from inconsistent copies of instruction
assessment evidence. It does not authenticate the producer, verify instruction
text or change live inference, publication behavior or scoring formulas.
