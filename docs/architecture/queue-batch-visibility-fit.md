# Offline queue batch visibility fit

`reviewQueueBatchVisibilityFit` is an internal offline helper in `@ctr/evidence`. It checks whether the last message in a caller supplied received batch can finish within its explicitly supplied visibility window. It does not change shared exports, runtime wiring, or evidence ceilings.

## Supported subset

The caller supplies at most 1,000 unique queue records in each of `before` and `after`, with one revision per side, a queue scope and name, source location, positive batch size, positive parallel slot count, positive per-wave duration, non-negative acknowledgement allowance, and a visibility window in milliseconds. The modeled completion bound is `ceil(batchSize / parallelSlots) * perWaveDurationMs + acknowledgementAllowanceMs`. A completion bound equal to the window fits; an excess reports the number of waves, total duration, and excess in milliseconds.

The caller must affirm a common visibility start and fixed processing model. Either missing assumption makes the result unavailable. `renewal: 'dynamic-guaranteed'` is supported only when `visibilityWindowMs` is the caller's finite guaranteed effective window for the whole processing bound. `dynamic-unbounded`, or a dynamic renewal without that finite guarantee, is unavailable. Findings compare queue identities across retained `before` and reviewed `after` records to distinguish a newly exceeded window from an existing excess. Missing or incomparable baselines are marked unverified. Diagnostics are bounded and sorted deterministically and carry `model_inferred` evidence.

## Limits

This helper does not choose broker defaults, parse queue configuration, infer renewal timing, establish a visibility start, or verify the supplied worst-case duration. It does not claim actual duplicate delivery or inspect a broker. A caller must bind normalized inputs, revisions, locations, assumptions, and guaranteed effective windows to the reviewed head. No finding or absence of a finding establishes runtime behavior.
