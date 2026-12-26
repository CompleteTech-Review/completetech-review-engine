# LocaleGuard CI evidence assessment

The LocaleGuard manifest already declares Playwright pseudo-localization and RTL
checks at Tier 1. JUnit normalization and head-bound upload admission exist as
building blocks; check annotations alone establish at most static evidence.
See [test normalizers](test-and-coverage-normalizers.md),
[upload admission](upload-admission.md), and
[check annotations](check-annotation-reconciliation.md).

`assessLocaleGuardEvidence` evaluates an already normalized, trusted snapshot for
one finding. It checks installation, repository and head consistency, accepts
Tier 1 or 2 records for the two declared tools, and raises a finding only for a
matching reproduced result with a consistent test or runtime source and level.
It retains stronger existing levels and returns matching references and text for
a card and summary. An empty complete snapshot says no CI evidence is available;
an incomplete snapshot says availability is unknown or that it is incomplete.
Passed and inconclusive results do not reproduce a finding. Tier 2 acceptance in
the helper does not add tools to the manifest's empty Tier 2 list.

This is an offline projection, not an ingestion or publication boundary. The
caller must authorize the installation and repository, establish the current head,
verify CI origin, execution, source, tier and tool provenance, and independently
associate each result with the finding. A report's claimed finding ID is not proof.
The caller must establish completeness and rebuild the snapshot when it changes.
The current admission mechanism needs an external authority to maintain current
head and revocation; a matching SHA supplied by a report is not sufficient.

Engine and Action maintainers must integrate trusted Playwright adapters and
existing alerts or check runs, authoritative finding association, current-head
and revocation checks, and the card and summary publication path. They must test
authorization and failures end to end in customer CI. No live customer CI,
GitHub execution or publication is demonstrated here.
