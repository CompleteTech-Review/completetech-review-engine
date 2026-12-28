# Independent assessment comparison preview

`/dashboard-preview/comparison` renders two fictional independent assessments
from a local fixture. It makes no session, API, model, policy, verifier or GitHub
calls and has no live actions. Finding identities are supplied by the fixture;
matching identities are shown as overlaps, while different identities remain
separate even when titles match. Different model votes on an overlap are marked
as a disagreement, with each assessment's reason and supplied verifier evidence.
Evidence links point to fictional observations on the same page; missing evidence
is explicitly unavailable. The component displays supplied policy decisions
separately from model votes and does not derive either one.

The running assessment is incomplete: a finding not yet reported by it is not
proof of absence, and its policy decision is unavailable. The responsive layout
repeats assessment headings in each finding so labels remain visible when stacked.
The fixture assumes unique finding identities within each assessment and is not a
validated interface for untrusted or production data. Original Product Spec v1.2
section 19 remains unavailable; an owner must provide it for comparison. Production
integration, authenticated data access, actual evidence and consensus policy are
outside this preview. Browser layout, contrast and keyboard review remain manual.
