# Planning interview lifecycle

[#305](https://github.com/CompleteTech-Review/completetech-review-engine/issues/305) (`CTR-E05-F04-T01`) calls for repository-unique session keys and reasons for specialist engagement. The interview model also covers the session key and round limit in [#841](https://github.com/CompleteTech-Review/completetech-review-engine/issues/841), the question cap and specialist ownership in [#658](https://github.com/CompleteTech-Review/completetech-review-engine/issues/658), and the question identifier in the answer command in [#660](https://github.com/CompleteTech-Review/completetech-review-engine/issues/660).

## Model

`createPlanningInterviewModel()` creates an independent in-memory interview store. All operations use a scope of `{tenantId, repositoryId, sessionKey}`. IDs are opaque, nonblank strings compared exactly. Reasons, prompts and answer text must also be nonblank and are retained as supplied. Operations return read-only snapshots. `getSession` returns `undefined` for an absent key in the requested scope.

| Operation                                         | Rule                                                                                                                                                                                                                                                                  |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `startSession(scope, roundLimit)`                 | Starts an `interviewing` session. The key is unique within the tenant and repository. The caller supplies a positive safe integer for the round limit.                                                                                                                |
| `engageSpecialist(scope, {specialistId, reason})` | Records why the specialist joined. Each specialist can be engaged once per session in this model.                                                                                                                                                                     |
| `openRound(scope, questions)`                     | Assigns the next sequential round number, starting at one, within the configured limit. A round has one to three questions. Each question has a prompt, exactly one engaged owning specialist, and a positive safe integer question number unique within the session. |
| `recordAnswer(scope, {questionNumber, text})`     | Records one fixture answer for a known question in the session.                                                                                                                                                                                                       |
| `finishInterview(scope)`                          | Explicitly sets `interview_complete`. Completion can precede the round limit and rejects further mutations. It grants no draft approval or publication permission.                                                                                                    |

The [synthetic fixture tests](../../packages/planner/test/planning-interview.test.ts) exercise these rules within a single model instance.

## Persistence and acceptance

[Migration 0037](../../packages/db/migrations/0037_planner_comment_runtime.sql) binds `planner_sessions` to a tenant, repository, issue and planner installation. It supports versioned immutable manual preview drafts and dry-run comment authorization. The owner chose to extend this lifecycle: [migration 0053](../../packages/db/migrations/0053_planner_interview.sql) binds each interview to an existing session and enforces session-key uniqueness within a tenant and repository. The [durable interview contract](planner-interview.md) and [checkbox runtime](planner-comment-runtime.md) describe its constraints and authorization requirements. Durable checkbox answers are append-only revisions per question and observation; this fixture permits only one answer per question. The in-memory model has no database or runtime wiring and does not establish concurrent update or actor authorization behavior. Integration and durable acceptance remain open. Database access must follow [ADR 0010](../adr/0010-enforced-tenant-database-sessions.md) for enforced tenant isolation.

[ADR 0005](../adr/0005-tech-writer-delivery.md) places Tech Writer delivery in the optional, separate planner GitHub App in M4. Under `CTR-REQ-052`, publishing requires live write access and approval bound to the exact draft version, followed by read-back of every object created. Those requirements and the M4 acceptance evidence remain external to the interview model. The [replacement engineering contract](../spec/replacement-contract-v1.md) defines the current acceptance boundary. Comparison with the original specification and figures remains tracked in [#236](https://github.com/CompleteTech-Review/completetech-review-engine/issues/236). The fixture tests establish model behavior only. Durable migration acceptance for #305 remains open.

## Planning-unit quote

[ADR 0006](../adr/0006-tech-writer-pricing.md) already defines the four pricing
bands. `calculatePlanningQuote` accepts an explicitly planned duration as a positive
safe integer number of whole minutes and returns a frozen quote. The accompanying
`renderPlanningSessionStartComment` renders that quote and its scope before a
session starts. The quote does not include a monetary price and the renderer does
not post a comment, start an interview, reserve units or charge for usage.

Main has no session-start comment delivery path or source of a planned interview
duration. The planner integration owner must collect the duration, render and
publish the quote before starting a session, and verify delivery. The existing
manual preview and round registration paths do not provide that behavior. Reservation
and settlement are separate work under `CTR-E14-F07-T02`.
