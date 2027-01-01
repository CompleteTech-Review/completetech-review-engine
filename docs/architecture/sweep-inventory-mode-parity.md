# Sweep inventory mode parity

The offline parity test runs `createOpenPrSweep` with legacy iterators and with
paged readers over equivalent synthetic inventories. Each coordinator has an
independent copy of the same webhook admission state. The fixture includes equal
PR numbers and head SHAs in different repositories, an empty repository, and a
new head on a later pass. It varies iterator order and page size, then compares
the complete sorted enqueue identities and each `admitted`, `reused` and
`failed` result.

The test feeds each sequence into a separate `createSweepReporter` instance and
compares the complete histogram samples and alert traces. The incomplete sweep
does not emit a histogram sample. A partial
installation inventory failure is followed by a complete recovery pass; the
incomplete result breaks alert continuity. These checks establish parity only
for equivalent inputs to the offline coordinator. They do not establish live
inventory completeness, authorization, production admission behavior, metrics
export or alert delivery. No polling interval is selected, and admission keys
and external readers are unchanged.
