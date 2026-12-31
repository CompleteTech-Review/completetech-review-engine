# Offline clone family file concentration

`detectCloneFamilyFileConcentration` compares complete, caller-normalized jscpd
family snapshots. The caller supplies stable family IDs matched across base and
head; each family contains normalized inclusive file spans. Only IDs present with
nonempty coverage in both snapshots are retained for comparison. Inputs must carry
executed Tier 0 `jscpd` provenance with the same version. Paths use the repository
relative POSIX validator. Incomplete snapshots return an explicit incomplete result
with no diagnostics; malformed snapshots and untrusted provenance fail closed.

For each retained family, the helper unions overlapping intervals independently
within each file and counts distinct covered lines. Adjacent but nonoverlapping
intervals remain separate source spans while contributing each covered line once.
A diagnostic is emitted for a head file only when its unioned coverage is strictly
more than half of the family's head total and the same file was at most half of the
base total. Exact halves do not qualify. Numerators and denominators are raw line
counts, and the diagnostic includes the merged source spans for that file on both
revisions. A zero base numerator represents a newly appearing path. Families and
spans are processed deterministically, and duplicate or overlapping spans do not
inflate coverage.

This is descriptive evidence only. It does not compare repository-wide clone
totals, infer quality or risk, run clone detection, perform family matching, or
select thresholds. Caller-supplied stable IDs and normalized spans are assumptions;
the caller must establish complete scans, match families, and account for block
moves. The helper is private and does not activate runtime behavior or external
calls. It enforces the existing clone-pair scale ceiling (2,000 families and 4,000
spans), and emits no source text or arbitrary metadata.
