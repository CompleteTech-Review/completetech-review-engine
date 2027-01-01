# Analytics property rename consumer impact

`compareAnalyticsPropertyRenameConsumers` compares two caller-normalized producer
event inventories with pinned consumer projections. A projection is keyed by event
and consumer version, and names one or more logical fields. Each logical field
lists its accepted producer property names as independent alternatives. A loss is
reported only when at least one accepted name exists in the earlier complete
inventory and none exists in the later complete inventory. The loss includes the
names that matched previously. A consumer already migrated to a surviving name is
not reported.

Events are isolated: a property name on one event never satisfies a projection for
another event. With an incomplete before or after inventory, comparisons are
inconclusive and do not report losses. A projection whose event is absent from a
complete later inventory produces an unresolved producer event diagnostic. Inputs
are strictly validated, reject duplicate event, property, consumer/event, and
logical field declarations, and have bounded event, property, consumer, field,
accepted-name, and output counts. Results are sorted deterministically and input
arrays are not mutated.

The supported subset is normalized event/property name inventories and explicit
consumer projections. This helper does not read analytics payloads, infer consumer
behavior, inspect source code, fetch schemas, or establish inventory provenance.
Producer property collision checks and payload validation remain separate. All
results are capped at `model_inferred`; completeness is supplied by the caller.
The comparator is internal and offline, with no sandbox execution, policy change,
or live integration.
