# DataSteward retention harness evidence

`assessDataStewardRetentionHarness` projects caller-normalized retention harness
facts through `assessDataStewardCi`. The caller supplies the applicable asset,
rule revision, observation window, assertion, finding association, applicability,
outcome and verification facts. An observation is eligible to reproduce a finding
only when its complete asset/rule/window/assertion/finding tuple matches a declared
assertion, it is applicable, its outcome is `failed`, verification is `complete`,
and its observation time falls within the supplied window.

Passing checks, pending deadlines, excluded records, incomplete verification,
unavailable fixtures and out-of-window observations do not promote evidence. The
projection does not calculate retention periods, choose applicability, verify a
deletion, or perform deletion. Distinct stores sharing one rule revision remain
separate through the asset identity. Attempt identities must be unique. Inputs are
bounded to 1,000 assertions and observations, identifiers are bounded to 128
characters, and malformed input produces a generic error without echoing values.

The shared assessor verifies installation, repository and head scope and provides
the evidence level and card/summary messages. A stale head or wrong repository is
rejected. Empty evidence uses the shared explicit no-CI-evidence text. This is an
offline projection of trusted normalized facts; authenticated ingestion,
independent caller-side association authority and live customer CI remain outside
this helper.
