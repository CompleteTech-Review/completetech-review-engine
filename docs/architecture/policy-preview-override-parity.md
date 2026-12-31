# Repository policy preview and override parity

`policy-preview-override-parity.test.ts` exercises repository file previews and
server override composition against the platform and organization policy layers
using only offline values.

The preview agreement case resolves the current file and each permitted proposed
file independently, then compares their effective mandatory-agent difference with
`previewRepositoryPolicyChange`. It also checks a repository-only agent removal,
while organization-mandatory agents remain effective, and independently verifies
the proposed file's stricter confidence, comment, provider, verifier, isolation
and review-unit values. A separate case confirms that an attempted inherited-floor
violation makes preview refuse the file and direct resolution throw.

The override case combines stricter settings with a weaker verifier value. It
checks that the stricter confidence, comment cap, provider subset and review-unit
cap apply, extra agents are added, inherited security requirements remain enabled,
and the rejected verifier change appears in conflicts with its base, attempted and
retained values. This captures the difference between refusing an invalid file and
keeping safe fields from a mixed server override.

The suite proves pure composition behavior only. It does not cover editing
authority, dashboard presentation, persistence, trusted revision retrieval or
atomic writes; those integrations remain open to their respective owners.
