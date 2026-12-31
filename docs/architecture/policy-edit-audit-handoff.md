# Repository policy edit preparation and audit

`handoffPolicyEdit` in `apps/api/src/policy-edit-handoff.ts` connects the
[repository policy helpers](repository-policy.md) to the
[tenant change audit writer](../../packages/db/README.md#change-audit-log).
Core already checked permitted choices, validated file proposals and resolved
override conflicts. The database already provided append-only events, retry
comparison and tenant queries. This API function adds repository authorization
checks, revision checks and an audit before releasing either proposal.

## Trust and revisions

The server supplies a checked `TenantDatabase` and a request-bound `resolve`
function. On every call the resolver must return current, plain data for the
verified actor and tenant, repository, per-choice actor permissions, repository
`allowedChoices`, trusted base SHA and decoded base file, platform and organization
layers, and current override revision. Use `null` for an absent override. The
server assigns one stable UUID per logical request and reuses it on retries.
Never populate this snapshot from the edit body or the PR head (CTR-REQ-023).

The input names the tenant and repository to match, the expected base SHA and
override revision, the choice and the proposed configuration. The function
snapshots the input before awaiting the resolver. Both the actor grant and the
repository policy must permit the exact choice. A mismatch with either expected
revision returns `stale` before any audit transaction. Invalid proposals and
denied requests also produce no preparation event.

| Choice            | Input and prepared result                                                                                                                                                                                               |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pull-request`    | `prepareRepositoryPolicyEdit` validates the full proposed file against inherited policy. The result carries the parsed configuration and fixed path `.github/multi-agent-review.yml`.                                   |
| `server-override` | The same helper validates the current base file for this choice. `resolveRepositoryPolicyOverride` checks the proposed agents and thresholds against that effective floor. The request UUID identifies the draft layer. |

Only new mandatory agents and strictly tighter thresholds appear in
`proposal.override`. Reordering a provider set adds no restriction. The result
also carries effective values and each conflict's field, base value, attempted
server value and retained value. An empty override means no change, even if
conflicts were reported. Paths, presets and instructions are invalid in an
override. File instructions remain untrusted data.

## What the event proves

`writeChangeAudit` records `configuration.policy_edit_prepared` or
`override.policy_edit_prepared` under the verified tenant with actor, repository
scope and resource, and trusted Git base SHA in `headSha`. The request UUID is
both event ID and request ID. Details contain only the choice, conflict count
and a SHA-256 digest over the schema-parsed file, its resolved policy, current
override revision and attempted override. This binds instruction-only edits and
rejected values without logging raw policy, instructions or conflict values.
The digest serves retry comparison and must be protected with the audit record.

Equal retries converge. Conflicting reuse, writer failure or an unconfirmed
commit returns `unavailable` without a proposal. A row may survive a lost
acknowledgment. Retry with the same identity and inputs. After confirmed commit
the function reads authority again and withholds the proposal on any drift or
read failure. The append records preparation even if delivery is withheld.
Only `prepared` carries a proposal. No event asserts delivery or application.

## Offline scope and rollback

The focused API test uses the real writer with synthetic tenant transactions.
It covers both modes, refusals, conflict resolution, concurrent retries, event
reuse, failed writes and changes during audit. It provides no live PostgreSQL,
GitHub, authentication or dashboard evidence. No route, PR creation, override
storage or authorization decision log is added.

The policy owner must decide mode availability and grants (#629) and how live
conflicts are displayed and audited (#630). The audit owner still controls actor
attribution and non-Git SHA provenance for business changes (#627). A live
integration must supply verified base reads, use the
[authorization boundary](authorization-boundary.md), and recheck permissions and
revisions atomically with any later write and its own audit. State can change
after the final read. Roll back by removing the handoff and preserving existing
audit rows. No schema or privilege change is required.
