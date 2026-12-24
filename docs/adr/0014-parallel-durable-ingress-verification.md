# 0014 — Parallel durable ingress verification gate

- **Status:** Accepted (delegated engineering decision)
- **Date:** 2026-12-07
- **Owner:** CompleteTech LLC
- **Supersedes:** none
- **Superseded by:** none
- **Tracking issue:** #1266, #1277, #1296, #1297, #1278, #1279 (Epic #1262; cross-ref #3, #195, #751, #1171; `CTR-OPS-003`)

The implemented gate now runs the direct and finite-send-latency profiles on
separate runners. Both feed the required verification check. The webhook queue
Terraform validation now runs once on the existing policy job in parallel
with the workspace checks. The aggregate requires all four jobs to succeed.
The original timing estimates below describe the earlier layout. The current jobs
and their responsibilities are documented in the [branch-protection runbook](../operations/branch-protection.md).

## Authority and context

The current program instruction delegates documented CI/platform engineering decisions and
implementation for Epic #1262 to the orchestrator while preserving strict zero-gap branch
protection on `main`, untouched `planning/manifest.*`, and zero weakened assertions. This
record documents that delegated engineering decision (following the precedent of
[ADR-0012](0012-provider-source-activation-boundary.md)) and preserves the live branch
protection ruleset [`.github/rulesets/main-protection.json`](../../.github/rulesets/main-protection.json)
unchanged. (Number `0013` is left open to avoid collision with pending PR #1309.)

### Measured baseline problem

In the measured hosted CI baseline window (`2026-11-18T20:00:00Z..2026-11-19T00:00:00Z`;
`293` runs, `294` run attempts, `899` job attempts, `153,087s` total runner compute), the
monolithic `verify` job (`Lint, typecheck, test, build`) was the sole `CI` critical path at
**`725s p50` / `779s p95`**. Even after Feature 1 (`.turbo/cache` and `NODE_COMPILE_CACHE`),
Feature 2 (moving `ingress-diagnostic` to `.github/workflows/ingress-diagnostic.yml`), and
Feature 3 (`database-owned` sharding), monolithic `verify` still runs **`~413s–460s`**
(`6m53s` on `ad4eaf9` PR #1312) because three durable-ingress/LocalStack steps serialize
**`~273s` (`~4.5 min`)** behind `Unit tests`:

1. `Initialize containers` (`localstack/localstack:4.2.0`): **`53s`**
2. `Local SQS contract` (`pnpm --filter @ctr/queue test:contract`): **`6s`**
3. `Joined durable ingress integration` (`pnpm --filter @ctr/api test:integration` — two
   intentional real-time ~97s 10× normal-plus-burst load profiles): **`214s`**

Leaving these steps serialized inside `verify` keeps every pull request waiting an extra
~4.5 minutes on the critical path after `.turbo/cache` accelerates lint, typecheck, unit
tests, and build. Deferring the topology decision blocks #1278 and #1279.

### LocalStack and PostgreSQL 16 consumer audit (#1297)

A repository-wide static audit across `.github`, `packages`, `apps`, `scripts`, `infra`,
`docs`, and `docker-compose.yml` covering both LocalStack/SQS tokens
(`localstack|4566|CTR_SQS_TEST_ENDPOINT|CTR_INGRESS_INTEGRATION`) and PostgreSQL 16
fixture binary tokens (`CTR_TEST_PG_BINDIR|initdb|pg_ctl|/usr/lib/postgresql`) confirms
that **no remaining step in `verify-core` requires `localstack/localstack:4.2.0` (`53s`
init) or PostgreSQL 16 binaries** once `Local SQS contract` and
`Joined durable ingress integration` move to a dedicated parallel job:

| Surface / File                                                                                                                                                                                                                                    | Category                                      | Uses live `127.0.0.1:4566` or PG16 in `verify-core`? | Evidence                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.github/workflows/ci.yml` (`Wait for LocalStack`, `Local SQS contract`, `Joined durable ingress integration`)                                                                                                                                    | Gating ingress steps                          | **Moves to `durable-ingress`**                       | Explicitly sets `CTR_SQS_TEST_ENDPOINT=http://127.0.0.1:4566` and `CTR_INGRESS_INTEGRATION=1`                                                                             |
| `.github/workflows/ci.yml` (`Install ingress fixture PostgreSQL binaries`)                                                                                                                                                                        | Ingress PG16 fixture                          | **Moves to `durable-ingress`**                       | Only consumed by `Joined durable ingress integration` (`CTR_TEST_PG_BINDIR=/usr/lib/postgresql/16/bin`)                                                                   |
| `infra/terraform/webhook-queue-validation/check.sh` & `queue.tftest.hcl`                                                                                                                                                                          | `Validate webhook queue module`               | **No**                                               | Uses `terraform init -backend=false`, `AWS_EC2_METADATA_DISABLED=true`, and `mock_provider "aws"`                                                                         |
| `packages/queue/test/contract.test.ts`                                                                                                                                                                                                            | Env-gated contract suite                      | **No** (skipped during `pnpm test`)                  | `const suite = process.env.CTR_SQS_TEST_ENDPOINT ? describe : describe.skip`; imports `../src/index.js` directly                                                          |
| `packages/queue/test/reference-visibility.experiment.test.ts`                                                                                                                                                                                     | Env-gated diagnostic experiment               | **No** (skipped during `pnpm test`)                  | `describe.skipIf(process.env.CTR_REFERENCE_EXPERIMENTS !== '1')`                                                                                                          |
| `apps/api/test/durable-ingress.integration.test.ts`                                                                                                                                                                                               | Env-gated integration soak                    | **No** (skipped during `pnpm test`)                  | `describe.skipIf(process.env.CTR_INGRESS_INTEGRATION !== '1')`; spawns `../src/index.ts` via `tsx` and imports workspace deps built by `pnpm --filter @ctr/api^... build` |
| `packages/evidence/test/service-roundtrip.test.ts`                                                                                                                                                                                                | Separate workflow (`evidence-operator.yml`)   | **No** (skipped during `pnpm test`)                  | Gated on `EVIDENCE_LOCALSTACK_ENDPOINT` / `EVIDENCE_SERVICE_TESTS_REQUIRED`                                                                                               |
| `apps/worker/test/queue-temporal.integration.test.ts`                                                                                                                                                                                             | Separate workflow (`queue-reference.yml`)     | **No** (skipped during `pnpm test`)                  | Gated on `CTR_QUEUE_JOIN_TESTS` / `CTR_QUEUE_JOIN_SQS_ENDPOINT`                                                                                                           |
| `packages/evidence/test/{loopback-http,aws}.test.ts`, `packages/queue/test/{local-client,unit}.test.ts`, `apps/worker/test/reference-configuration.test.ts`, `apps/api/test/durable-ingress-config.test.ts`, `scripts/turbo-environment.test.mjs` | Pure offline config/URL validation unit tests | **No**                                               | String/URL fixtures only; zero sockets opened to port `4566`                                                                                                              |
| `.github/workflows/{ingress-diagnostic.yml,evidence-operator.yml,queue-reference.yml}`, `scripts/dev/{seed,check}.sh`, `docker-compose.yml`                                                                                                       | Other workflows & local dev                   | **No** (outside `verify-core`)                       | Each defines its own LocalStack service container                                                                                                                         |

**Local empirical check and hosted confirmation boundary:** On `70c2bf6` in a clean
worktree with port `127.0.0.1:4566` confirmed unbound (Python `socket.bind(("127.0.0.1",
4566))` succeeded), `/usr/lib/postgresql` absent, and `pg_config`/`postgres`/`initdb`
absent from `PATH`, the full `pnpm verify` suite (`pnpm format:check && pnpm lint && pnpm
typecheck && pnpm test && pnpm build && pnpm boundaries`) completed with exit code `0`
(`16/16` Turbo tasks; `592` modules / `1,660` dependencies boundary-checked). Local
verification did not invoke `Validate webhook queue module` (audited statically as
`mock_provider "aws"` with `-backend=false`); definitive runtime confirmation of
`verify-core` (with no LocalStack service, Terraform validation included) and
`durable-ingress` (executing `Local SQS contract` and both 1,000-offer ingress load
profiles after `pnpm --filter @ctr/api^... build`) is merge-gating on hosted `ubuntu-24.04`
in #1278.

## Decision drivers

- **Zero branch-protection gap:** `Local SQS contract` and
  `Joined durable ingress integration` must remain mandatory on every pull request
  targeting `main` before, during, and after rollout, with no unprotected window and no
  ruleset deadlock.
- **Fail-closed semantics:** A failed, skipped, cancelled, missing, duplicated,
  path-filtered, or renamed prerequisite or required check must block merge and fail
  offline guards (`scripts/check_required_checks.py`, `scripts/verify_gate.py`, and
  `scripts/tests/test_ruleset_scripts.py`).
- **Critical-path reduction without weakening assertions:** Decouple `~273s` of serialized
  LocalStack + SQS + ingress soak work from `verify-core` while preserving identical load
  profiles, zero-loss assertions, the PG16 `apt-get` guard, `.turbo/cache`,
  `NODE_COMPILE_CACHE`, and validated gating failure checkpoints
  (`CTR_REFERENCE_FAILURE_FILE` / `ingress-gating-failure-*`).
- **Repository consistency and atomic rollback:** Match the proven fail-closed aggregate
  architecture already used by `Database migrations`
  ([`docs/operations/database-ci-shards.md`](../operations/database-ci-shards.md)) and
  avoid unnecessary live ruleset mutation and multi-step rollback fragility.

## Options considered

| Dimension                                                      | Option A: New required check context (`Durable ingress integration`) in `main-protection.json`                                                                                                                                                                                                                                               | Option B: Fail-closed aggregate under `Lint, typecheck, test, build` (`verify` needs `[verify-core, durable-ingress]`)                                                                                                                                                                                                                                       |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Ruleset edit (`main-protection.json` + `apply-ruleset.sh`)** | **Required:** expands required checks from 4 to 5 and executes live `PUT repos/.../rulesets/26424543`                                                                                                                                                                                                                                        | **None:** preserves all 4 required checks in `main-protection.json`; verified zero-drift with read-only `check-ruleset.sh`                                                                                                                                                                                                                                   |
| **Zero-gap rollout complexity**                                | **2 sequential PRs + 1 live ruleset apply:** PR 4A adds `durable-ingress` while `verify` still runs ingress (temporary duplicate 214s soak, temporary failure-artifact name disambiguation, and temporary export/live drift window) -> `apply-ruleset.sh` + `check-ruleset.sh` -> PR 4B removes duplicate ingress & LocalStack from `verify` | **1 atomic PR:** `verify-core` and `durable-ingress` run in parallel; `verify` (`Lint, typecheck, test, build`) aggregates both with `if: ${{ always() }}`. Zero gap, zero duplicate soak, zero export/live ruleset drift                                                                                                                                    |
| **`check_required_checks.py` contract impact**                 | Standard required-check validation + dedicated job/step guard for `durable-ingress`                                                                                                                                                                                                                                                          | Exact `VERIFY_AGGREGATE` allowlist + strict context-to-job ownership binding (`ci.yml:verify`), duplicate-key YAML rejection, and closed contracts for `verify-core` and `durable-ingress`, mirroring `DATABASE_AGGREGATE` + `OWNED_DATABASE_FAILURE_ARCHIVES`                                                                                               |
| **Cancellation / skip fail-closed behavior**                   | Native GitHub ruleset rejection on `failure`/`cancelled`; a `skipped` required check is treated by GitHub as passing, so job-level `if:` must remain forbidden by `check_required_checks.py`                                                                                                                                                 | Because GitHub treats a `skipped` required check as passing, `verify` runs with `if: ${{ always() }}` so any prerequisite `failure`, `cancelled`, `skipped`, empty, or unexpected result makes `verify` execute and exit `1` (`failure`) across all 49 status/unset pairs; if the workflow cancels `verify` itself, conclusion `cancelled` also blocks merge |
| **PR UX**                                                      | Shows 5 required checks (`Durable ingress integration` separately)                                                                                                                                                                                                                                                                           | Shows `Core lint, typecheck, test, build`, `Durable ingress integration`, and required aggregate `Lint, typecheck, test, build` in PR checks (identical UX to `Database migrations` + its 6 prerequisites)                                                                                                                                                   |
| **Critical-path latency (modeled)**                            | `max(verify-core, durable-ingress)` (~4–4.5 min faster than 725s baseline; ~1–2.5 min faster than post-F1 warm `verify`)                                                                                                                                                                                                                     | `max(verify-core, durable-ingress) + ~10–20s` aggregate runner (~3.8–4.3 min faster than 725s baseline)                                                                                                                                                                                                                                                      |
| **Total runner compute (modeled)**                             | LocalStack `53s` init moves (does not vanish); adds `durable-ingress` setup/build (~40s modeled; net slight increase)                                                                                                                                                                                                                        | Same + `~10–20s` aggregate runner (~+50–60s modeled; exact hosted p50/p95 and total runner-minutes must be measured separately on hosted CI)                                                                                                                                                                                                                 |
| **Rollback safety**                                            | **3-step reverse-ordered sequence** (PR re-adding ingress to `verify` -> live `apply-ruleset.sh` dropping 5th context -> PR deleting `durable-ingress`); wrong order deadlocks merges or opens a protection gap                                                                                                                              | **1 atomic revert PR** through standard branch protection with zero live GitHub ruleset mutations                                                                                                                                                                                                                                                            |

## Decision

**Adopt Option B: retain the four existing required status check contexts in
`.github/rulesets/main-protection.json` and convert `verify`
(`Lint, typecheck, test, build`) into a fail-closed `always()` aggregate over two parallel
unconditional prerequisite jobs (`verify-core` and `durable-ingress`), mirroring
`Database migrations`.**

### Actionable contract rules

1. **`verify-core` (`Core lint, typecheck, test, build`):**
   - Runs on `ubuntu-24.04` (`timeout-minutes: 20`) with `NODE_COMPILE_CACHE`, **no
     `services` block** (no `localstack:4.2.0` container), and no ingress PG16
     installation step.
   - Executes `Validate webhook queue module`, dependency install, `Restore Turborepo cache`
     (`.turbo/cache`), `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test`,
     `pnpm build`, and `pnpm boundaries` in order.
   - Has no job-level `if`, `continue-on-error`, `strategy`, `uses`, `needs`, `defaults`,
     or `container`, and zero step-level `if`, `continue-on-error`, or `working-directory`
     controls.
2. **`durable-ingress` (`Durable ingress integration`):**
   - Runs in parallel with `verify-core` on `ubuntu-24.04` (`timeout-minutes: 20`) with
     `NODE_COMPILE_CACHE` and `services.localstack` (`localstack/localstack:4.2.0`,
     `SERVICES: sqs`, port `4566:4566`).
   - Builds workspace dependencies (`pnpm --filter @ctr/api^... build`) before
     `Wait for LocalStack`, then runs `Local SQS contract`
     (`pnpm --filter @ctr/queue test:contract`, `CTR_SQS_TEST_ENDPOINT=http://127.0.0.1:4566`),
     `Install ingress fixture PostgreSQL binaries` (with the PG16 `apt-get` guard checking
     `initdb`, `postgres`, `btree_gist.control`, and `setpriv`),
     `Create private ingress failure directory` (`CTR_REFERENCE_FAILURE_FILE`), and
     `Joined durable ingress integration` (`id: joined-ingress`,
     `pnpm --filter @ctr/api test:integration`, `CTR_INGRESS_INTEGRATION=1`,
     `CTR_SQS_TEST_ENDPOINT=http://127.0.0.1:4566`,
     `CTR_TEST_PG_BINDIR=/usr/lib/postgresql/16/bin`).
   - Retains the exact failure-only checkpoint validation and upload steps as its final two
     steps:
     - `Validate sanitized ingress failure checkpoints` (`id: validate-ingress-failure`,
       `if: ${{ failure() && steps.joined-ingress.outcome == 'failure' }}`), validating
       `${CTR_REFERENCE_FAILURE_FILE}.{direct,finite-send-latency}.json` via
       `apps/api/test/support/validate-reference-checkpoint.mjs` into a private staging
       directory;
     - `Retain sanitized ingress failure checkpoints`
       (`if: ${{ failure() && steps.validate-ingress-failure.outcome == 'success' }}`),
       uploading only the two validated regular files via pinned
       `actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9` as
       `ingress-gating-failure-${{ github.run_id }}-${{ github.run_attempt }}`
       (`if-no-files-found: ignore`, `retention-days: 3`).
       Validation explicitly authorizes upload: a failed validator prevents raw-checkpoint
       publication. No preceding step may carry `if` or `continue-on-error`.
3. **`verify` (`Lint, typecheck, test, build`):**
   - Declares `needs: [verify-core, durable-ingress]`, `if: ${{ always() }}`,
     `runs-on: ubuntu-24.04`, `timeout-minutes: 10`, and a single `bash` step binding
     `VERIFY_CORE_RESULT` and `DURABLE_INGRESS_RESULT` via `env:` and running
     `test "$VERIFY_CORE_RESULT" = success && test "$DURABLE_INGRESS_RESULT" = success`.
4. **Offline fail-closed guards (`scripts/check_required_checks.py`, `scripts/verify_gate.py`, and `scripts/tests/test_ruleset_scripts.py`):**
   - Reject duplicate YAML mapping keys before comparison via a strict YAML loader.
   - Bind `"Lint, typecheck, test, build"` exclusively to `ci.yml:verify` and
     `"Database migrations"` exclusively to `ci.yml:database`, preventing job-ID rename
     bypasses.
   - Enforce exact allowlist equality for `VERIFY_AGGREGATE`,
     `INGRESS_LOCALSTACK_SERVICE`, `INGRESS_FAILURE_VALIDATE`, and
     `INGRESS_FAILURE_ARCHIVE`, plus closed job controls and required gating steps/envs on
     both `verify-core` and `durable-ingress`.
   - Provide automated fail-closed negative controls for all 49 aggregate status/unset
     combinations (including `skipped` and `cancelled`), missing/duplicated/masked `needs`,
     relaxed `if:` / `continue-on-error` / `||`, job-ID rename bypass, duplicate YAML keys,
     tampered failure-checkpoint validation/upload authorization, missing or mutated
     SQS/ingress steps/envs, re-introduced `localstack` in `verify-core`, missing required
     context, path-filtered PR trigger, and renamed required job.

## Zero-gap rollout sequence

### Active sequence (Option B — chosen)

1. **Pre-flight live drift check:** Confirm `bash scripts/check-ruleset.sh .github/rulesets/main-protection.json` exits `0` against live ruleset `main-protection` (id `26424543`) before rollout. Unexpected live drift is a stop-and-investigate condition.
2. **Single atomic PR (#1277 + #1278):** Commit ADR-0014 (`docs/adr/0014-parallel-durable-ingress-verification.md`, `docs/adr/README.md`, `docs/governance/03-register.md`), update `.github/workflows/ci.yml` (`verify-core`, `durable-ingress`, `verify` aggregate), add `scripts/verify_gate.py`, update `scripts/check_required_checks.py`, `scripts/tests/test_ruleset_scripts.py`, and `docs/operations/branch-protection.md`.
3. **Pre-merge verification:** Pass all offline guards (`actionlint -color`, `zizmor --offline --format=plain .github/workflows`, `shellcheck scripts/*.sh scripts/dev/*.sh`, `python3 scripts/check_required_checks.py`, `python3 -m unittest discover -s scripts/tests -p 'test_ruleset_scripts.py' -v`, `python3 -m unittest discover -s scripts/tests -p 'test_database_job_partition.py' -v`, `python3 -m unittest discover -s scripts/tests -p 'test_workflow_path_closures.py' -v`, `node --test scripts/database-shards.test.mjs scripts/turbo-environment.test.mjs`), independent 3-way cross-family adversarial review, and hosted GitHub Actions runs on the exact PR head proving:
   - `verify-core` passes without LocalStack (including Terraform validation and unit/build/boundary suites);
   - `durable-ingress` executes `Local SQS contract` and both 1,000-offer `Joined durable ingress integration` profiles with zero skips/misses;
   - `Lint, typecheck, test, build` aggregate and all other 3 required checks pass.
4. **Protected merge & ruleset zero-drift proof (#1279):** Merge through standard branch protection (no `--admin`, no bypass), then run read-only `bash scripts/check-ruleset.sh .github/rulesets/main-protection.json` confirming exit code `0`, `enforcement=active`, explicit `bypass_actors: []`, and exact 4-check match on `main`.

### Reference staged sequence (Option A — not selected; required if a future ADR promotes `Durable ingress integration` to a standalone required check)

1. **Stage 1 (PR A):** Add parallel `durable-ingress` job in `ci.yml` while `verify` still runs ingress (using a distinct temporary failure-artifact name to avoid collision) and add `Durable ingress integration` to `.github/rulesets/main-protection.json`. Merge only after exact-HEAD hosted CI emits and passes the new context.
2. **Stage 2 (Live ruleset apply):** Snapshot live ruleset `26424543`, verify no unexpected prior drift, run `bash scripts/apply-ruleset.sh .github/rulesets/main-protection.json`, and immediately verify `bash scripts/check-ruleset.sh .github/rulesets/main-protection.json` exits `0` (on failure, restore snapshot immediately and abort).
3. **Stage 3 (PR B):** Only after Stage 2 verifies green on `main`, remove duplicate ingress steps and `services.localstack` from `verify`.

## Rollback runbook

### Option B rollback (atomic single-PR revert)

1. **Pre-check live ruleset state:** Run read-only `bash scripts/check-ruleset.sh .github/rulesets/main-protection.json`. Unexpected live drift is a stop-and-investigate condition — never blindly overwrite live ruleset state.
2. **Revert cleanly per linear-history merge method:** `main-protection` enforces `required_linear_history` (squash or rebase, no merge commits). Revert the squash commit with `git revert <commit_sha>` (or revert the commit range if rebased) on a rollback PR targeting `main`, restoring monolithic `verify` and prior `scripts/check_required_checks.py` / `scripts/verify_gate.py` / `scripts/tests/test_ruleset_scripts.py` while preserving any intervening changes landed after #1278.
3. **Verify restored behavior before merge:** Pass all offline guards (`actionlint`, `zizmor`, `check_required_checks.py`, `test_ruleset_scripts.py`) and verify hosted logs on the rollback PR confirm monolithic `verify` executes both `Local SQS contract` and `Joined durable ingress integration` and retains `Validate`/`Retain sanitized ingress failure checkpoints`.
4. **Post-rollback ruleset check & emergency restoration:**
   ```bash
   bash scripts/check-ruleset.sh .github/rulesets/main-protection.json
   ```
   If an owner-investigated incident (or rollback of a future Option A ruleset edit) requires re-applying the committed `.github/rulesets/main-protection.json` export, execute with owner approval and immediately verify read-only:
   ```bash
   bash scripts/apply-ruleset.sh .github/rulesets/main-protection.json
   bash scripts/check-ruleset.sh .github/rulesets/main-protection.json
   ```
   (For any Option A rollback, ingress coverage must be restored in `verify` and merged to `main` _before_ running `scripts/apply-ruleset.sh` to remove a required check context, and `durable-ingress` may only be removed _after_ `scripts/check-ruleset.sh` confirms the restored ruleset is active.)

## Consequences

- **Positive:** Cuts ~3.8–4.3 minutes (modeled vs baseline) off required-check wall-clock critical path by running `verify-core` (without 53s LocalStack init) in parallel with `durable-ingress`; preserves zero-gap protection with 1 atomic PR, 0 live ruleset mutations, and 1-PR atomic rollback.
- **Negative:** Adds ~10–20s aggregate runner boot after the slower prerequisite completes and modestly increases total runner-minutes (~+50–60s modeled for `durable-ingress` setup/build plus aggregate runner, since LocalStack's 53s init moves rather than vanishing); intentional edits to `verify`, `verify-core`, or `durable-ingress` must update `scripts/verify_gate.py` and `scripts/tests/test_ruleset_scripts.py` together (identical contract maintenance model to `Database migrations`).
- **Follow-ups:** #1278 (implementation, negative controls, and hosted verification), #1279 (post-merge read-only `scripts/check-ruleset.sh` zero-drift proof).
- **Reversibility:** High — single atomic revert PR through standard branch protection.

## Evidence

- **Measured hosted baseline (`2026-11-18T20:00:00Z..2026-11-19T00:00:00Z`):** `verify` (`Lint, typecheck, test, build`) = `725s p50` / `779s p95` (`localstack:4.2.0` init `53s` + `Local SQS contract` `6s` + `Joined durable ingress integration` `214s` = `~273s` serialized). Post-F1/F2/F3B warm `verify` on `ad4eaf9` (PR #1312, run `47812405090`) = `413s` (`6m53s`).
- **Live ruleset baseline (`2026-12-07`):** `bash scripts/check-ruleset.sh .github/rulesets/main-protection.json` exited `0` against live ruleset `26424543` (`enforcement=active`, `bypass_actors=[]`, 4 required status checks enforced on `main`).
- **Baseline offline guards (`2026-12-07`):** `scripts/check_required_checks.py` passed (`4/4`); `scripts/tests/test_ruleset_scripts.py` passed (`84/84` on `ad4eaf9`, extended to `91/91` with verify-aggregate negative controls).
- **LocalStack & PG16 audit (#1297, `2026-12-07`):** Static repo-wide search across `.github`, `packages`, `apps`, `scripts`, `infra`, `docs`, and `docker-compose.yml` + local `pnpm verify` exit `0` with `127.0.0.1:4566` confirmed unbound (`socket.bind`), `/usr/lib/postgresql` absent, and `pg_config`/`postgres`/`initdb` absent from `PATH`.
- **Cross-family adversarial review (`2026-12-07`):** Draft ADR and guard contract reviewed independently across OpenAI (`gpt-6.2-astra`), Anthropic (`claude-fable-5-2`), and Ollama Cloud ZDR (`kimi-k3.1-pro`); all agreed on Option B and identified the context-owner binding, duplicate YAML key rejection, closed prerequisite contracts, honest runner-minute modeling, and hosted cold-run confirmation requirements incorporated above.
- **Modeled vs. measured distinction:** Post-decoupling wall-clock latency and net runner-minute delta remain modeled until measured on hosted `ubuntu-24.04` runs in #1278.

## Approval

| Date       | Actor                                             | Action                                        |
| ---------- | ------------------------------------------------- | --------------------------------------------- |
| 2026-12-07 | Epic #1262 Feature 4 Sub-Orchestrator (delegated) | Proposed and accepted (delegated engineering) |
