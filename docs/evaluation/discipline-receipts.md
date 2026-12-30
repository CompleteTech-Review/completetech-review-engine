# Offline per discipline recorded receipt report

`disciplineReceipts` in `packages/evaluation/src/discipline-receipts.ts` combines
`groupedReceiptReport` receipt validation with `disciplineCorpusMetrics`. The caller
supplies records from one trusted tenant, an independently sourced corpus identity,
and its complete case-to-discipline assignment list. The helper performs no storage,
network, provider or agent calls and does not infer discipline labels from predictions.

Every run is validated by `groupedReceiptReport`, including failed, cancelled,
timed-out and incomplete runs. Each receipt must carry the supplied corpus digest.
Exact replayed run identities count once; conflicting records for the same run are
rejected. A completed run must contain exactly one result for every assigned case,
with no missing or extra cases, because the existing discipline scorer enforces that
boundary. Its results are scored independently by discipline. Stable rows include
the run ID, full pinned configuration, discipline, clean case count, false blocks
and false-block rate. Different preset versions remain distinct in each run's
configuration and are never pooled.

Incomplete runs appear in a separate sorted list and do not contribute metric rows.
The false-block rate is false blocks divided by clean cases; when a discipline has
no clean cases, the rate remains `null`. A clean case that blocks is counted by the
existing recorded case result. The report establishes consistency of trusted inputs,
not the authenticity of the corpus, assignments, receipt writer or execution claims.
It sets no quality floor and makes no storage changes.
