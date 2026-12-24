# Connector terms enablement guard

Refs #325 (`CTR-E06-F05-T01`), CTR-REQ-031 and CTR-REQ-047.

The trusted registry operator accepts `enable-subscription`, a tenant ID, and a JSON file containing only `connectorId` and `idempotencyKey`. It reads the administrator-provisioned subscription configuration and current terms review, then calls `@ctr/review`'s `checkConnectorTermsForEnablement`. The database checks the actual login's tenant authorization and atomically rechecks both record revisions, approval, scope and expiry before recording activation. The operator checks the effective state after the write before reporting success. Retrying the same key and unchanged evidence is idempotent. Changed evidence requires a new key. Errors do not disclose database details.

The subscription command requires a dedicated database login. The ordinary registry pool rejects the privileged functions it uses. The operator's database login and tenant argument are privileged operational inputs. Keep credentials and authority provisioning outside user access. The database owner controls configurations, review records and operator authorizations. No real provider terms approval or live subscription account is provisioned by this change. Creating and deciding reviews is separate work (#326).

Grant the operator schema usage and execution of `subscription_read_configuration`,
`subscription_read_review`, `subscription_enable_connector` and
`subscription_connector_effective`. Do not grant access to the four underlying
tables. The two readers lock and check the login's authorization before returning
any configuration or reviewer details. The writer checks authority before looking
up the connector. The database enforces trimmed identifiers with the same
256 UTF-16 code unit limit as the operator guard and rejects nonfinite dates.
Use read committed isolation for all four calls. Effective-state checks reject
older snapshots, lock the records that establish authority and compare expiry
against the database clock after any lock wait.

The guard accepts a matching approved review only during `[reviewedAt, expiresAt)`. Missing, malformed, revoked, rejected, expired, future-dated or mismatched records deny enablement. A decision is a preflight snapshot. The write rechecks the revisions and current time under database locks. Effective state must be checked afresh before any future subscription use. Changes in the configuration, review or operator authorization invalidate it. This change provides no subscription provider adapter or invocation path and does not change managed API activation.

The operator authorization has a generation number. Any change advances it,
including disabling and re-enabling the same login. Retained activations from
an earlier generation remain ineffective. Enable the connector again with a
fresh idempotency key after confirming the current review. An attempt that
waits for another transaction on the same key rechecks expiry before it can
succeed. Rollback requires a reviewed plan for the retained records. The down
migration refuses to discard nonempty authority or activation tables.

The operator propagates cancellation through preflight and database operations.
Cancellation before the activation transaction starts committing prevents the
write. Once commit is in flight, a lost acknowledgement or an interrupted
readback can leave an activation in place. Reconcile by retrying with the
same key and unchanged evidence. The database rejects truncation of retained
authority records, including by the owner, to prevent reuse of old revisions.

Review timestamps accept whole seconds or one to three fractional-second digits with UTC or numeric offsets. Higher precision is rejected before parsing because the trusted clock and comparisons use milliseconds. These revision and expiry semantics are an engineering contract derived from the recorded-review requirement. The original Product Spec v1.2 remains unavailable. Tests use synthetic provider names and records only.
