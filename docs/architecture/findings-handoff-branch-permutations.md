# Findings handoff branch permutations

The findings-only handoff accepts a caller-assembled ordered array of structured
finding records. The findings channel has a 1,000 record schema limit, independently
of the encoded context byte budget: 999 and 1,000 records are accepted when the
configured byte budget can hold them, while 1,001 records are rejected.

Records from multiple branches retain the caller's supplied order, including records
with repeated IDs. JSON round-trip and branch reordering tests exercise that behavior
against a realistic shared pull request base. Every record must remain a strict core
finding for the requested head; a wrong head or undeclared transcript field anywhere
in the array rejects the whole build, with no partial context returned. A fresh turn
using the same base contains no findings. The model step schema and workflow inputs
are unchanged.

This verifies deterministic offline composition only. It does not authenticate who
assembled the array or prove branch provenance; callers must authorize each finding
before supplying it to the builder.
