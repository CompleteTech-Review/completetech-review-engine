# Independent assessment comparison preview

`/dashboard-preview/comparison` renders two fictional independent assessments
from a local fixture. It makes no session, API, model, policy, verifier or GitHub
calls and has no live actions. Finding identities are supplied by the fixture;
matching identities are shown as overlaps, while different identities remain
separate even when titles match. Different model votes on a unique one-to-one
overlap are marked as a disagreement, with each assessment's reason and supplied
verifier evidence. Evidence links point to fictional observations on the same
page; missing evidence is explicitly unavailable. Both the display and Markdown
export use the same deterministic alignment by supplied identity. Each assessment
is validated on its own; if either repeats an identity, all findings for that
identity are shown and the row is marked ambiguous rather than selecting a first
match. Distinct assessment positions remain distinct even when their display
names match. The component displays supplied policy decisions separately from
model votes and does not derive either one.

The running assessment is incomplete: a finding not yet reported by it is not
proof of absence, and its policy decision is unavailable. The responsive layout
repeats assessment headings in each finding so labels remain visible when stacked.
The preview validates non-empty finding identities and handles repeated identities
as ambiguous, but it is not a validated interface for untrusted or production data.
Markdown sanitizes displayed values and omits verifier destinations and evidence
labels. Original Product Spec v1.2
section 19 remains unavailable; an owner must provide it for comparison. Production
integration, authenticated data access, actual evidence and consensus policy are
outside this preview. Browser layout, contrast and keyboard review remain manual.
