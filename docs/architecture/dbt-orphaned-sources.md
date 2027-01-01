# DataSteward classified source lineage regressions

`compareDbtOrphanedSources` checks whether a source classified by caller supplied metadata was reachable from the declared in-scope model cohort in the prior manifest and is no longer reachable in the later manifest. It compares dbt `unique_id` values, so model renames that change a unique ID do not silently preserve cohort membership. Classification records are supplied separately from manifests; classification values identify eligible sources but are not copied into results.

The result distinguishes a lost cohort, where none of the declared model IDs remain models in the later manifest, from a changed dependency, where at least one declared model remains but no longer reaches the source. A source must still be declared in the later manifest to be reported as an orphaned source. Each regression retains one deterministic prior route, capped at 128 IDs with an explicit truncation flag. Surviving alternate routes prevent a regression.

Traversal delegates to `projectDbtModelLineage`. Any cycle, unresolved reference, missing dependency list, or traversal-limit diagnostic makes the comparison inconclusive and suppresses absence findings. Duplicate model IDs and duplicate classification records are rejected. Results and diagnostics remain `model_inferred` and expose IDs and path evidence only.

The helper reads caller-decoded manifest dependency records. It does not invoke dbt, parse SQL, establish that data was accessed, or prove that a source was deleted or is disused. Loss of declared lineage does not by itself establish deletion, disuse, or a compliance breach; a DataSteward or data owner must review the context and make those determinations.
