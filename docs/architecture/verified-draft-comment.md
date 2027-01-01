# Offline verified draft comment

`renderVerifiedDraftComment` renders a publication-ready draft comment from an
assembled register, a successful verifier result and a successful correction
readback. The verifier and readback must carry the same version and digest, and
their final requirement revisions must agree. Every assembled requirement is
matched by key and checked for exact statement text, source and status; order in
the register does not affect verification. Missing, extra, duplicate or changed
requirements are refused.

The comment includes the summary, complete requirement register, assumptions,
open questions, verifier status and the readback's accumulated moved-to-proposed
keys. Pending verification, unresolved contradictions, a further required
revision or stale bindings prevent rendering. User supplied text is flattened
and encoded so Markdown structure, HTML, and mention references cannot become
active comment content.

This is a pure renderer. It does not call GitHub, approve a draft, establish
trusted vendor identities, compute or authenticate the digest, or decide whether
the register or answer set is complete. The caller must assemble and bind the
exact draft contents, run independent verifier passes, and control any eventual
publication. No live publication is performed.
