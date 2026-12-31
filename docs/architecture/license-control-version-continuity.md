# Offline license control version continuity

`projectLicenseControlVersionContinuity` composes two independently supplied
`projectLicenseControlCoverage` inputs. Each side carries its own scan and policy
snapshot identity assertions and an exact package name and version coordinate.
Both projections must contain the requested package row. Side by side output keeps
the old and replacement package versions distinct, including policy observations
that are still attached to the old version; those observations remain unmatched on
the replacement side.

Observed control identifiers on the old coordinate are compared with identifiers
on the replacement coordinate. Retained identifiers and missing controls are
reported only when policy bundle, standard, mapping version, and scanner evidence
are comparable. A change to policy revisions is reported separately and suppresses
control loss conclusions because the policy mapping basis changed. Scanner evidence
is comparable only when evidence level and the supplied origin, tool, and version
match. Otherwise the report is `incomparable` and contains no missing or retained
control conclusions. Exact repeated policy observations are collapsed by the
existing coverage projection and preserve occurrence counts. Unmatched outcomes
from both sides remain available in the embedded projections.

The result preserves both original scan evidence levels and scanner provenance,
and preserves each policy observation's existing evidence level and source. It
does not raise caller claims to `static_tool`. Snapshot identities and provenance
are caller supplied assertions; this function does not authenticate them, verify
scanner execution, or establish that the package coordinates describe a complete
dependency upgrade. Each side inherits the existing coverage bounds of 2,000
reviewed packages and 1,000 policy outcomes.

This is an offline evidence comparison only. It does not run scanners, select or
interpret legal rules, decide whether a license or control is acceptable, produce
a compliance determination, or activate a gate. Callers remain responsible for
trusted ingestion, package correspondence, snapshot binding, and interpreting
revision changes. Scanner version equality is a conservative comparability check,
not proof that two scanner runs used identical configuration or catalogs.
