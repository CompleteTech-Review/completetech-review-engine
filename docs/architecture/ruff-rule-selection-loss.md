# Ruff rule selection loss

`compareRuffRuleSelectionLoss` compares trusted, already expanded per-file Ruff
rule inventories for base and head with normalized Ruff change evidence. It does
not run Ruff, open Python files, or interpret repository configuration. The
caller supplies configuration references, tool versions, complete inventory
status, and any unsupported dynamic-setting signal.

Inventories are comparable only when both are complete, neither reports
unsupported dynamic settings, both use the same configuration reference and
Ruff version, and both normalized reports match that version. Every base file
must map to a head file by identical path or explicit one-to-one correspondence;
all changed head files need an inventory. Missing coverage and unmatched paths
return an inconclusive result without `static_tool` evidence.

The result separates rules absent from every head inventory from per-path losses.
It also lists head diagnostics whose rules remain enabled and changed Python
files with no report diagnostic overlapping changed lines. An empty report is
valid when its enclosing evidence is supplied as complete. All output ordering
is deterministic and the evidence format is versioned as
`ruff-rule-selection-loss-v1`.

Input bounds are 5,000 files per inventory and 100,000 rule IDs per inventory.
This evidence describes only caller-provided expanded inventories and normalized
reports. It does not authenticate their source, prove Ruff ran, prove whole-file
cleanliness, or establish runtime, CI, test, drill, or load-test results. Trusted
extraction, configuration provenance authority, Ruff sandbox execution, and
handling settings that cannot be statically expanded remain open to the evidence
and CleanCode owners.
