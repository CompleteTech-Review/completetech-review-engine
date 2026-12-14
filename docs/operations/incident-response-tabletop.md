# Incident-response tabletop evidence checklist

Refs #182, #717, and #718. Use local fixture cards and a manually advanced clock
to rehearse evidence collection for token revocation, model-connection disable,
and spend stop. Label the worksheet **synthetic tabletop** and bind the receipts
to its fictional exercise ID. Perform every action with a fictional resource and
keep the packet in local scratch. The exercise traces to `CTR-REQ-017` in the
[planning manifest](../../planning/manifest.yaml).

## Set up the exercise

- [ ] Record the exercise ID, source revision, fictional organization and three
      target IDs. Use a second fictional scope to check for collateral changes.
- [ ] Assign fictional roles for facilitator, incident lead, authorized operator,
      and independent observer. The observer verifies effects separately from the
      operator who requests them.
- [ ] Set a target duration and a minimum spend-observation window in whole
      seconds before the first signal. A five-minute target and a one-minute
      window are example values for this exercise.
- [ ] Prepare a simulated alert about a credential, a model connection, and
      spend-bearing work in the same fictional scope. Prepare applied, missing,
      and delayed receipt cards so the facilitator can vary the result.

## Collect the evidence

- [ ] Start the exercise clock at zero when the facilitator reveals the first
      signal. Record the signal, the lead's declaration time, and the declared
      scope. Use the same clock for all subsequent entries, including the cutoff.
- [ ] For each row, record one simulated operator command or button as an action
      request. Record its ID, target, operator, authorization decision, and
      request time. Have the observer collect the matching audit and effect
      records separately. Component names below are labels for exercise cards.

| Control                  | Independent effect to record                                                         |
| ------------------------ | ------------------------------------------------------------------------------------ |
| Token revocation         | The fixture rejects the scoped credential.                                           |
| Model-connection disable | New work is blocked. Queued and in-flight work has a recorded disposition.           |
| Spend stop               | Admission and runtime spend are blocked. Exhaustion produces a non-approving result. |

- [ ] For every control, record that the comparison scope behaved as before.
      Give each request, audit and effect record its own ID. Match the exercise,
      scope and target on all three records, and reference the request ID from
      the audit and effect. The audit names the acting operator and records an
      applied outcome. The effect names the independent observer and comparison
      scope and records the observed outcomes. For spend stop, record both
      cumulative meter readings. They must match across the predeclared interval
      from the start of meter observation to the effect observation.
- [ ] Record when the audit and effect were actually observed on the fake clock.
      Make the request at or after the incident declaration. Both observations
      must fall on or after the request and at or before the cutoff. The spend
      window begins on or after the spend-stop request. Save missing, denied,
      duplicate, or conflicting evidence as gaps in the exercise record.

## Score and debrief

- [ ] Calculate elapsed seconds from the first signal to the latest required audit
      or effect observation across all three controls. Record **within target**
      if the elapsed duration is at most the predeclared target, and **late** if
      it exceeds the target. If any control lacks valid authorization, an applied
      audit, or the full independent effect evidence by cutoff, record
      **unverified** and leave the elapsed duration blank.
- [ ] Save the result, supporting record IDs, and evidence gaps. Record the
      lesson, a corrective action, the responsible exercise role, and what
      evidence will verify the correction on replay. A completed tabletop has a
      within-target result and a recorded debrief.

## Product acceptance

Use this checklist to prepare the drill. Product acceptance follows the native
dependencies. #469 supplies admission and runtime cap evidence, including a
non-approving result on exhaustion. #717 then needs evidence that each of the
three controls takes one action for an authorized operator and that every action
is audited. With that tooling, #718 requires a recorded simulated incident
with an agreed target, verified containment within that target, and documented
lessons. Keep #182 open until both children meet their criteria and are closed,
and the containment outcome has been demonstrated with accepted evidence.
