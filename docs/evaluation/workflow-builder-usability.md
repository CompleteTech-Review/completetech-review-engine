# Workflow builder usability study

This is a preparation for CTR-E18-F15-T02 (#656), not a completed study.
No participant sessions or participant findings are recorded here. Both issue
criteria remain open. The study depends on CTR-E18-F15-T01: the current
[builder draft](../architecture/workflow-document.md#builder-draft-preparation)
is unmounted, only reorders nodes, and cannot establish tenant model availability
or complete validation. Its automated tests are not user study evidence.

## Before recruiting

The product owner should determine when the builder and presets are ready for
study and choose the study environment. Engineering should provide the build,
a resettable test tenant with synthetic data, a working validated editor and a
safe way to inspect the resulting document and validation response. Record the
revision, environment, browser, input method and setup for every session.
Use an isolated environment with no real providers, customer data or live
publication. Arrange one available model and one unavailable model for the test
tenant, with their availability independently established by the test setup.
If that setup or a complete builder is unavailable, record the blocker and do
not present the draft as the completed builder.

Recruit three distinct intended users. Obtain consent for observation and any
recording according to the team's approved process. Use participant codes;
keep identities, contact details, recordings and raw notes in an approved
restricted location, not in this repository. Record the approved evidence
location without credentials or private addresses. Participation and withdrawal
are voluntary; a participant can stop at any time. Accessibility needs and
assistive technology should be accommodated and recorded only with consent.

## Session procedure

Run each participant separately from the same reset starting state. A facilitator
reads the scenario and task below verbatim, observes without giving hints, and
records actions, pauses, errors and the participant's own words. Encourage
thinking aloud without suggesting controls or answers. Set a common time limit
before the first session and record it. If a participant requests help, record
exactly what was provided and when; allow them to continue, but do not count the
attempt as unaided. Record abandonment, timeouts and technical failures as such,
not as successes. Do not make changes to the product or task between sessions;
if a change is unavoidable, record it and treat results as a different cohort.

Read to the participant:

> You are setting up a review workflow for a test repository. Create a workflow
> that starts when a pull request is opened, runs a model step, and then finishes.
> Use an available model for your test tenant. Check the workflow using the
> product's validation controls and leave the result ready for inspection. Please
> say what you expect to happen as you work. You may stop or ask for help at any
> time.

After the unaided task, ask the participant to explore the unavailable model and
explain what the interface says about using it. Record whether it is unavailable
for selection or clearly blocked, the reason shown, and any ambiguity. This is a
usability observation for CTR-REQ-006, not a security or authorization test.
Ask what was confusing and what they expected instead, without proposing an answer.

## Assessment and record

For each participant, independently inspect the resulting document and diagnostic
response against the task: a pull-request trigger, a connected model step using
the available model, and a finish node, with no missing or invalid dependencies.
Record what validation actually establishes; incomplete or unavailable policy
checks are not a valid result. Count an attempt as unaided success only when the
participant completes the task within the common limit without help and the
inspected workflow and complete validation support the task. A mere reordered
list, a draft with unverified model availability, or a facilitator repair does
not count. Three distinct unaided successes are needed for the first criterion.

Copy the following record into the approved evidence location for each session;
use redacted, consented observations for any repository summary.

| Field                                                         | Record  |
| ------------------------------------------------------------- | ------- |
| Participant code; session date                                | Pending |
| Revision; environment; browser; input method                  | Pending |
| Consent and permitted evidence; evidence location             | Pending |
| Starting state; available/unavailable model setup; time limit | Pending |
| Task outcome; elapsed time; help and timing                   | Pending |
| Document and validation evidence; incomplete checks           | Pending |
| Unavailable model behavior and explanation                    | Pending |
| Observations, quotes, errors and points of confusion          | Pending |
| Unaided success, failure or unverified; reason                | Pending |

After all sessions, record each finding with its supporting participant codes,
observed behavior, impact, frequency, relevant evidence reference and proposed
follow-up owner. Separate observations from interpretations and unresolved
questions. Record contradictory observations and limitations as well as successes;
do not infer a finding from an empty template. The study lead should publish a
sanitized summary and link the evidence according to the team's approved process.
Findings are recorded only after actual observations are documented.
