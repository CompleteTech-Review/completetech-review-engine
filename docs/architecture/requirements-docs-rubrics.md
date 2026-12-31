# Requirements and documentation review contracts

The model registry exports an internal contract map for SpecTrace and DocSmith.
Each entry pins the same versioned rubric reference used by its specialist schema,
builds the review suffix from the existing core prompt builder, declares the
agent-specific wire fields, and validates complete returned finding rows with the
existing core domain schema.

The caller puts the verified shared PR context at the start of the invocation. The
contract suffix adds the core rubric prompt after that prefix; it does not copy
linked requirement text into another prompt message. SpecTrace findings carry a
nonblank requirement field to identify the requirement under review. DocSmith
findings keep `affectedAudience` and `recommendation` as separate required fields.

Structured output is an object containing a `findings` array. Each row is strict:
unknown keys, mismatched agent IDs, non-open statuses, and evidence above
`model_inferred` are rejected by domain validation. SpecTrace supports
`missing-requirement`, `incorrect-calculation`, `broken-workflow`, and
`acceptance-criteria-coverage`. DocSmith supports `missing-documentation`,
`outdated-documentation`, `broken-example`, and `onboarding-friction`.

This module compiles requests through `checkProviderRequest` for the selected
provider's structured-output capability. It does not register stages, activate
providers, or change policy.
