# Paired quality input ownership

Paired quality shift and per PR finding rates use one validated, detached capture of evaluation rows and case to pull request mappings. Each document is validated within the evaluation store's existing document size bound; the complete batch is not encoded as one document. Both grouping and paired case/head matching read that captured data, so a caller mutation or a changing collection iterator cannot make the two projections disagree.

The paired report also copies both selectors before validation and returns those captured selectors. Callers may edit their original configurations after the report returns without changing the report. Conflicting mappings remain invalid, and ordinary input ordering does not affect paired counts, exclusions, unmapped totals, or null precision and recall rates.
