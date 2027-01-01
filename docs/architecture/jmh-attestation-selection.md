# JMH attestation selection

The private `assessPerfLensJmhComparisonWithAttestation` entry point accepts an
outcome attestation that independently names a benchmark, JMH mode, parameter
map and score units. It compares those fields with the caller's requested
selection before delegating to the existing comparison adapter. Parameter maps
are compared by sorted key and value, so key order is irrelevant and omitted
maps are equivalent to empty maps. A different size, benchmark, mode or unit is
rejected before delegation.

The input uses sanitized JMH result records with finite primary metric scores
and revision SHAs. A matching sample is selected independently for each
revision. Missing records remain unknown and incomplete; stale revision and
finding bindings remain inconclusive under the existing comparison rules.
Existing callers of `assessPerfLensJmhComparison` keep their current input
shape and behavior.

This is offline evidence binding only. The adapter does not authenticate who
produced an attestation, execute Java, infer outcomes from scores or validate
benchmark provenance. Outcome and evidence source are supplied by the trusted
caller. Results expose evidence level, evidence references and a summary card;
benchmark parameter values are not included in the returned result.
