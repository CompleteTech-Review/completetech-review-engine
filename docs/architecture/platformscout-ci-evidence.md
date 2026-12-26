# PlatformScout CI evidence assessment

The specialist manifest already names Playwright browser projects, Actions matrix
builds, emulators, BrowserStack and Sauce Labs as enhanced sources. Upload admission
and normalizers are building blocks, but do not connect these sources to findings.
See [upload admission](upload-admission.md) and [evidence uploads](evidence-uploads.md).

`assessPlatformScoutEvidence` accepts a bounded normalized snapshot and a finding.
It checks installation, repository and head consistency, Tier 1 or 2, supported
source identities, and consistent test/runtime evidence levels. Only reproduced
results associated with the finding can raise its evidence level; existing stronger
levels are retained. It returns references and wording for a card and summary,
including a plain absence statement for a complete empty snapshot. An incomplete
snapshot is explicitly identified and cannot establish absence.

This is an offline projection, not an ingestion or publication integration. The
caller must independently authorize access, verify source identity and execution,
current head and snapshot completeness, and establish each finding association;
claims in a report or matching identifiers alone do not establish these facts.
Tier 1 and 2 are accepted without assigning a tier to any particular source;
the manifest declares the sources at Tier 1. Runtime verification requires a
verified runtime observation, not merely a CI check or test result.

The engine and companion Action maintainers must supply trusted source adapters,
current-head and revocation controls, association authority, and connect this
assessment to review cards and summaries. The current upload API accepts SARIF
only; no live customer CI, check runs or alerts are tested here. Activation also
requires the controls in the upload admission document.
