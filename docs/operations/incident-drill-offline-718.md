# Offline incident drill record

Issue #718 · CTR-E21-F10-T02 · 2026-12-26

This is a single-person paper rehearsal using the
[tabletop worksheet](incident-response-tabletop.md), not an accepted operational
incident drill. The source reviewed was main revision
`14a192ec68b9283eb314fb8a5646f011bac864e8`. One assistant acted as facilitator,
lead, participant and observer; no independent observer or operational responder
participated. No system was contacted or changed for the rehearsal.

Before the signal, the exercise set a **fictional** 300-second target and cutoff.
This is an exercise parameter, not an owner-approved target. The imaginary clock
and cards below do not measure actual response time. The scope was one invented
organization, Cedar, and connection C version 2; the comparison scope was later
invocations of that exact connection version, plus already dispatched work. The
scenario was suspected provider credential exposure with possible paid calls.

| Imaginary time | Card and exercise decision                                                                                                                                                                         |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0 s            | Signal S1: possible credential exposure for Cedar, connection C version 2. Declare an incident; actual impact and in-flight work are unknown.                                                      |
| 30 s           | Request R1: the proposed incident lead asks an authorized operator to disable C version 2 and verify the outcome. Authorization is **unconfirmed**; no action is performed.                        |
| 60 s           | Observation O1: the source review identifies a synthetic test for exact-version disable and later invocation denial. It is not an audit or outcome card for R1, nor evidence of deployed behavior. |
| 90 s           | Request R2: seek issued-token revocation and a spend stop from the responsible authorities. Authorization, interfaces and outcomes are **unconfirmed**; no action is performed.                    |
| 300 s          | Cutoff: no matching applied audit and independent outcome cards for R1 or R2. In-flight work remains unknown.                                                                                      |

Result: **unverified**; elapsed containment time is blank. Neither the fictional
target nor the issue's containment criterion is demonstrated. No fictional applied
or outcome cards were invented to fill the gaps. In particular, a disable cannot
establish that an already dispatched external call was cancelled, a token was
revoked, or paid work stopped. The existing
[control handoff](incident-control-handoff.md) explains these limits.

## Lessons and follow-up

| Lesson                                                                                                    | Proposed action and responsible role                                                                                                                               | Evidence that would verify the correction                                                                                                                     |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A later-invocation denial is narrower than incident containment.                                          | Incident tooling implementer: provide authorized, audited controls for token revocation, connection disable and spend stop, including treatment of in-flight work. | Each action's identity and authorization, audit receipt and independent scoped outcome in the target environment.                                             |
| Without an adopted target, responder and independent outcome evidence, a timed result cannot be accepted. | Operating owner: set the target and cutoff, designate responders and observer, then arrange an isolated timed exercise after the controls are available.           | Approved target, scoped timeline from first signal to last verified outcome, matching audit and independent outcome records, and an observer-reviewed result. |
| An unverified result still identifies useful gaps.                                                        | Exercise lead: retain sanitized lessons and track corrective actions through the established process.                                                              | A reviewed exercise record with action ownership, completion references and a repeat result.                                                                  |

These are proposed follow-ups, not claims of assignment or completion. The
owner's accepted exercise, evidence and target remain outstanding.
