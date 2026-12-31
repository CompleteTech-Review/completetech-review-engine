# Offline Project triage field proposals

`proposeProjectTriageValues` projects Priority, Readiness, Readiness Note and Size from a `buildTriagedPlan` result onto Project items. It requires one explicitly approved issue-to-item binding for every plan issue. Bindings must name the same Project, and an item can belong to only one issue. The complete Project inventory must be bound to that Project as well.

Priority, Readiness and Size resolve by exact expected option name to an observed option ID. Readiness Note resolves to the exact supplied text. The field definitions describe the expected types and option names; they do not create fields or choices. Missing fields, conflicting observed types and absent expected or observed choices are returned as unresolved diagnostics. No values are proposed for unresolved fields.

An omitted `readinessNote` creates no proposal, so this helper does not clear existing customer data. A supplied note is preserved exactly, including whitespace. Ready, Blocked and Needs input readiness values are carried through as triage describes them; this helper does not infer notes or alter readiness.

Results are sorted by issue key and field definition order, independent of binding order. Repeating the call with the same inputs yields the same descriptive result. This helper performs no writes, authorization, remote reads, freshness verification, item membership verification, or approval capture beyond requiring the caller to provide `approved: true`. The caller must establish those input facts and separately implement any approved write/readback flow. It does not assign dates or invent options.
