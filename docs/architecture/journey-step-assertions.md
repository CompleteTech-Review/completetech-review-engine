# JourneyWise Playwright step assertions

`assessJourneyStepAssertions` is an internal adapter around
`assessJourneyWiseCi`. It accepts bounded normalized flow, step, attempt,
assertion and trusted finding-link records. A failed assertion contributes
`test_reproduced` evidence only when its flow is the reviewed flow, its step ID
exists in that flow, its expected destination or state matches that step, its
attempt was executed and completed in the same flow, and its finding link
matches the reviewed finding and installation, repository and head.

The assertion is joined to an attempt by attempt ID, so retries with different
results remain distinct. A failure in another flow, an unexecuted or interrupted
attempt, an assertion for an unknown step, an expectation mismatch, or an
unmatched finding link contributes no reproduction evidence. Step IDs, rather
than labels, distinguish repeated labels across a flow. Existing normalized CI
evidence is still passed through the head-bound assessment and checked by its
strict scope schema.

The adapter returns only the established evidence level, opaque evidence
references and notices. It does not return step text, page content, trace data,
or screenshot bytes. Authentication, authorization, normalization and
verification that a finding link is trusted remain caller responsibilities;
this is not an artifact ingestion path and does not change evidence policy or
the package's public exports.
