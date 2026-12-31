# Installation billing offboarding decision

`decideInstallationBillingOffboarding` evaluates one prior installation binding
and one authoritative observation acquired against that binding revision. It
classifies verified deletion and a confirmed owner change as offboarding. Both
stop future execution under the old binding and return a proposed payer
reconciliation only when the billing association matches the binding's tenant,
installation and former account. The proposal key is stable for a given
binding scope, installation revision, transition and payer, so callers can
suppress duplicate requests across repeated observations while submitting a
new proposal if the scoped payer changes.

An observation for another binding revision, installation or App is stale and
cannot produce a reconciliation proposal. A same-owner rename leaves execution
active; suspension remains a distinct lifecycle state. Missing transfer owner
evidence is ambiguous and fails closed. Billing evidence for another
installation is never joined by tenant or payer alone.

The decision carries retention review using the ADR 0013 seven calendar year
financial and reconciliation floor and archive-before-purge requirement. Legal
holds, unresolved billing disputes and incomplete evidence mark that review
held. The function does not delete records, execute a payment action, move
entitlements, or grant authority to a new owner. Callers remain responsible for
enforcing the returned stop decision and submitting a proposed reconciliation
through a separately authorized, durable workflow.

The automated scenario test covers deletion, transfer, repeated observations,
stale revision after reinstall, same-owner rename, unrelated installation
billing, corrected payers, unresolved disputes, suspension, ambiguous ownership
and legal holds.
This is offline decision evidence; it does not prove live GitHub ownership,
durable reconciliation delivery, or production retention enforcement.
