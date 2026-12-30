# Preview candidate snapshot

`previewAdmittedSuggestions` detaches the review, candidate edits and ranges before
its first admission read. Both authorization reads remain in place. Composition uses
the captured values after the second read, so caller changes to candidate text,
finding order or placement while either read is pending cannot change the preview.
The second admission must still match the validated first observation; an unavailable,
revoked or changed read returns no payload.

An unprovable position remains summary-only. Successful output keeps the reviewed
commit and the adapter's dry-run contract with no writes. This offline check does not
prove that the snapshot belongs to the labeled commit or provide a live publication
head check; the authoritative live path remains open.
