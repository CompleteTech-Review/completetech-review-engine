# Selection mode decision boundary

The core selection decision recognizes locked, preset choice, model choice, agent
customization, workflow builder and advanced. Locked denies selection changes.
The other modes grant no action by default: a trusted administrator must explicitly
grant the exact action for the selected mode. There is no implicit hierarchy between
modes or actions. Each grant must be an enumerable own data property containing
a dense array of actions. Every action index must be an own data property.
The request, grant map and action arrays must not be proxies because proxy traps
can hide fields or actions. Unknown input and malformed grants are denied. Connection and
permission administration are outside this selection decision and cannot be granted
through it.

This is a pure decision primitive, not an integrated authorization boundary. Its
caller must derive the mode and grants from current trusted tenant and repository
administration, authenticate and authorize the actor, enforce policy and approved
model availability, and deny before any side effects. It must also handle audit,
concurrent revocation and failures. Never accept grants from a request as authority.
The existing policy resolver provides tightening rules for its own fields; the tier
mapping readback does not establish approved assignments or selection authority.

The original spec section 11 is unavailable in the reconstructed edition. The owner
must provide or confirm the mode-to-action semantics and delegation scope; engineering
must integrate and test enforcement at actual entry points once policy, tier mapping,
and approved catalog authority are available. Until then this function does not
establish that any deployed mode enforces admin controls or that all sensitive
operations are denied by default.

The core selection-mode test exercises every mode and action against matching,
missing, other-mode and other-action grants, including locked mode, and checks
that the decision leaves grants unchanged. The existing CI unit-test job runs it
through `pnpm test` and the core package's Vitest test discovery. These tests prove
only the local decision contract; they do not demonstrate enforcement at a user
entry point or a live CI run.
