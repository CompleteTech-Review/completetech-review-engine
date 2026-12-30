# Scenario example row loss evidence

`detectScenarioExampleRowLoss` compares two caller-normalized inventories of
expanded Gherkin Scenario Outline rows. Each outline has a stable caller key,
each Examples block has a key within that outline, and each expanded row has a
key within its block. The comparison identity includes the path, outline key,
Examples key, row key, and each individual normalized requirement reference. A
loss lists only the previous references no longer covered by that row. Source
line numbers and input ordering are retained only for the previous location;
they do not affect identity. Separate Examples blocks therefore remain distinct
even when their row keys match.

Before comparing, the module passes each inventory through
`correlateGherkinOutlineTrace`, which expands outline and block references and
uses `correlateRequirementTraceLinks` to bind them to caller-authorized targets.
Any ambiguous or unmatched target makes the result incomplete. A loss is
reported only when both target inventories are complete, both expansions are
complete, and every row reference resolves uniquely. Otherwise the function
returns `status: incomplete` with no confirmed losses. Reported evidence stays
at `model_inferred`; this is structural comparison evidence and does not claim
that a scenario ran or passed.

The module accepts parsed, normalized data only. The caller must provide stable
outline, Examples-block, and row keys, parse and fully expand Gherkin, normalize
references, authenticate and authorize targets, bind each inventory to its
intended snapshot, and set both completeness flags truthfully. Keys are bounded
to 256 characters and inventories to 10,000 outlines, blocks, or rows. This
helper does not fetch project or GitHub data, parse feature files, infer missing
rows, or execute tools. No tool execution is claimed by this evidence.
