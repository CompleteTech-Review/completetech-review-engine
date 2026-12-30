# PlatformScout device session results

`assessPlatformDeviceSessionResults` projects bounded, normalized BrowserStack
and Sauce Labs records onto one finding. Each record carries its provider, opaque
session ID and attempt, device, operating system, browser version, test identity,
head and repository scope, and a finding association explicitly marked as
independently verified. Provider local session IDs are namespaced by provider.
Records for the same provider session attempt that disagree are treated as a
conflict and cannot promote evidence.

Only a completed `assertion_failed` result on a supported device with an exact
finding and test identity match can promote evidence. Provisioning errors,
unavailable devices, cancellations, passes and unrelated failures do not
reproduce an assertion. The explicitly supplied `source` determines whether a
qualifying result can support `test_reproduced` or `runtime_verified`; provider
identity does not imply a runtime observation. Existing stronger finding levels
are retained. Card and summary wording cover empty and incomplete snapshots.

The strict schema accepts only opaque session and evidence references; provider
URLs and credentials are not fields. This is an offline projection over synthetic
input. It does not connect to providers, verify their records, or itself establish
that an association or current head is trustworthy. The caller must verify
provenance, association, current head and snapshot completeness before invoking
it. No provider integration or public package export is added.
