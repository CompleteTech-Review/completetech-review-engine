# Definition of Ready

<!-- ctr-key: CTR-E01-F06-T03 -->
<!-- Based on Figure 12. Applies before an issue is labelled status:ready. -->

An item is Ready when every box below is true. If a box cannot be ticked, the item
stays in triage with the missing label (`needs:owner`, `needs:input`,
`needs:decision`, `needs:adr` or `needs:design`) and a note saying what is missing.

## Scope

- [ ] **Outcome** — the issue states the observable result, not only an activity.
- [ ] **Owner** — one accountable person or role is assigned.
- [ ] **Scope boundary** — what is in and what is explicitly out, including the
      surfaces and repositories affected.
- [ ] **Acceptance criteria** — testable statements covering behaviour, error paths
      and the implicit requirements (tests, docs, compatibility).
- [ ] **Trace** — the `ctr-key`, requirement id (`CTR-REQ-*` or `CTR-OPS-*`) and
      parent feature/epic are recorded.

## Prerequisites

- [ ] **Dependencies** — blocking issues are closed or the item records why it can
      proceed in parallel.
- [ ] **Decisions** — no open `needs:adr` or `needs:decision` question changes the
      public behaviour this item implements.
- [ ] **Design** — for customer-facing surfaces, the design source is linked.
- [ ] **Environment** — the required services, credentials or fixtures are
      identified; a manual step is labelled `needs:manual-step`.
- [ ] **Risk** — security, data-loss, compliance and cost risks are classified with
      the matching `risk:*` label.

## Sizing and verification

- [ ] **Size** — XS/S/M/L is recorded, and the item is about one pull request
      (roughly ≤25 files and ≤800 changed lines excluding tests and generated code).
- [ ] **Test plan** — the tests to add or change and the commands to run are named.
- [ ] **Rollback** — a reversible path exists, or the irreversible effect is called
      out for owner approval.

## Ready label

`status:ready` means all of the above are satisfied, not that work has started.
Starting work without this checklist is allowed only for an incident, and the gap
must be recorded in the pull request.
