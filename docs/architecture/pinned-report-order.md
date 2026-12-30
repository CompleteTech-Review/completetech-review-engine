# Deterministic grouped receipt reports

`groupedReceiptReport` groups recorded receipts by corpus digest and pinned agent,
preset and model versions. Timeout settings remain outside that identity, so a
group can contain several validated configuration digests.

The report sorts those digests and uses the configuration bound to the smallest
digest as its representative configuration. The representative therefore describes
one deterministic member of the group; it does not imply that every run used that
timeout budget. The complete sorted digest list remains available on the group.

Completed run and case counts include only completed receipts. Metrics aggregate
the retained completed case counts, so rates use their weighted denominators rather
than averaging per-run rates. Incomplete runs remain listed separately. Time to
first review and cost per PR remain unavailable until receipts measure them.

This is an offline report over validated receipts. It makes no live-provider or
baseline claim.
