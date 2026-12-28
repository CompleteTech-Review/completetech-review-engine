# Offline verified receipt comment

`renderVerifiedReceiptComment` renders a completion comment from an approved
binding and per-kind approved counts, the ordered diff and its readback evidence.
It uses the partial receipt projection to check event bindings, object identities,
digests and full plan coverage. Any pending or remaining object prevents rendering.
The approved binding must match the receipt binding and the counts of every kind
must equal the verified objects. Counts distinguish created, updated and reused
unchanged objects, including relationship objects. Issue numbers are supplied by
key, cover every verified issue exactly once and must be distinct positive safe
integers. Consecutive numbers are compressed without bridging gaps. The caller
supplies the number of ready issues, which must fit the issue total, and HTTPS
project and first-view URLs. The renderer rejects URL credentials and checks both the
supplied and parsed URLs for characters unsafe in Markdown links.

The caller must authenticate the approval, establish that the plan and approved
counts cover the complete approved draft, and provide authentic, current readback
observations and issue-number mappings for the same binding. The function cannot
verify readiness, link destinations or ownership, nor does it retrieve a view.
It trusts the supplied evidence and reports update separately from unchanged reuse;
it does not independently prove whether a create occurred. It neither posts a
comment nor authorizes a write, changes verification state, retries, or contacts
GitHub. A live integrator must supply durable verification and ensure posting
occurs only after readback passes; live write and posting acceptance remain open.

The prior partial projection already checked ordered readback, matching bindings,
object identity and evidence digests; it did not render a completion comment or
compare approved counts and issue numbers.
