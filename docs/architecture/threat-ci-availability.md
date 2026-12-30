# ThreatSentinel CI availability

`projectThreatCiAvailability` projects an independently authorized installation,
repository and head scope together with the completed result from
`ingestHeadScanningAlerts`. Completed ingestion results retain the admitted scope,
so the projection can reject a result from another installation, repository or
head before inspecting alert records. The projection recognizes normalized
`codeql` and `owasp-zap` observations. It emits the same fixed text for the card and
summary and never copies report messages into either output.

A complete snapshot with no recognized observations confirms absence. A completed
snapshot with a recognized observation reports availability. Missing permission or
incomplete pagination reports unknown availability. The projection does not change
finding evidence levels, select trusted sources, promote observations, run scanners,
retrieve customer data or publish results. The caller still owns authorization,
source trust and lifecycle. Inert synthetic fixtures exercise both recognized tool
identifiers through the existing normalizer; they do not establish live CodeQL or
ZAP compatibility or availability.
