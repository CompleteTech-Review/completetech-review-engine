# Previous review inventory at admission

Each call to `planAdmittedIncrementalComparison` copies the previous reviewed SHA,
agent IDs and their path lists, and finding IDs and statuses before calling the
capture reader. The copy belongs to that call. Changing a scope or reopening a
finding while the read is pending can affect a later call only.

The worker copies dense arrays by their own numeric indices. It applies the
[planner's limits](incremental-path-attribution.md#input-limits) before copying
each array, with a shared budget of 30,000 paths across up to 256 agents and a
limit of 10,000 findings. Sparse or oversized inventories fail before the read.

Once the capture arrives, `readAdmittedSnapshot` copies the reader's scalar
binding fields, checks that copy against the pins and capture, and returns it
with the parsed snapshot. Reusing the reader's binding for another head leaves
earlier results unchanged, including ineligible comparisons and
[large PR previews](admitted-large-pr-preview.md).

Only a matching merge base makes the [comparison](admitted-incremental-comparison.md)
eligible. The planner then validates the copied inventory, selects agents whose
exact scopes overlap either side of a rename or another changed path, and
schedules every originally open finding at the admitted head. A divergent merge
base yields a checked snapshot with no plan.

The caller supplies the complete previous review. The worker keeps no inventory
between calls, fetches no additional diff and dispatches no work. The
[admitted read](admitted-capture-reader.md) checks authorization at read time.
Any later action still requires current authorization and head checks.
