# DataSteward retention window precision

Retention harness timestamps are validated ISO date-times with an explicit
timezone. Window ordering and inclusive endpoint checks preserve every accepted
fractional second digit, including trailing zeroes, and compare the represented
instants after applying their timezone offsets. Distinct instants less than one
millisecond apart therefore remain distinct, while equivalent timestamps with
different offsets compare equal. Reversed windows are rejected at the same
precision before evidence is projected.

Only a matching, applicable, failed observation with complete verification inside
the inclusive window can support `test_reproduced`. Passing, pending, excluded,
incomplete, unavailable, and out-of-window observations do not qualify. Asset,
rule revision, assertion, finding, and attempt association requirements remain in
force. The shared CI assessor continues to provide consistent card and summary
messages. This precision guarantee applies to the offline normalized-facts
projection; it does not change retention policy or run a deletion harness.
