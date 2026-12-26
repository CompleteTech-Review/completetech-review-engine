"""Reviewed, exact fail-closed policy for the parallel verify aggregate (ADR-0014).

Expectations are committed constants from the reviewed CI contract, never inferred
from the candidate workflow. Added keys are rejected as well as altered values.
"""

from __future__ import annotations

from pathlib import Path

from database_shards import OWNED_ENV, PG16_INSTALL_GUARD, WORKFLOW_ENV, _exact

VERIFY_CONTEXT = "Lint, typecheck, test, build"

VERIFY_AGGREGATE = {
    "name": VERIFY_CONTEXT,
    "needs": ["verify-core", "durable-ingress", "durable-ingress-latency", "policy-examples"],
    "if": "${{ always() }}",
    "runs-on": "ubuntu-24.04",
    "timeout-minutes": 10,
    "steps": [
        {
            "name": "Require workspace, ingress and policy checks",
            "shell": "bash",
            "env": {
                "VERIFY_CORE_RESULT": "${{ needs.verify-core.result }}",
                "DURABLE_INGRESS_RESULT": "${{ needs.durable-ingress.result }}",
                "DURABLE_INGRESS_LATENCY_RESULT": "${{ needs.durable-ingress-latency.result }}",
                "POLICY_EXAMPLES_RESULT": "${{ needs.policy-examples.result }}",
            },
            "run": (
                'test "$VERIFY_CORE_RESULT" = success && test "$DURABLE_INGRESS_RESULT" = success '
                '&& test "$DURABLE_INGRESS_LATENCY_RESULT" = success && test "$POLICY_EXAMPLES_RESULT" = success\n'
            ),
        }
    ],
}

COMMON_SETUP = [
    {
        "name": "Checkout",
        "uses": "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
        "with": {"persist-credentials": False},
    },
    {
        "name": "Install pnpm",
        "uses": "pnpm/action-setup@73e46992e05b19abd31f2f3c20e0e7370d762115",
        "with": {"version": "10.33.0", "run_install": False},
    },
    {
        "name": "Set up Node.js",
        "uses": "actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce",
        "with": {"node-version-file": ".node-version", "cache": "pnpm"},
    },
    {"name": "Install dependencies", "run": "pnpm install --frozen-lockfile"},
]

TURBO_CACHE_STEP = {
    "name": "Restore Turborepo cache",
    "uses": "actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9",
    "with": {
        "path": ".turbo/cache",
        "key": (
            "turbo-verify-v2-${{ runner.os }}-"
            "${{ hashFiles('.node-version', 'pnpm-lock.yaml', "
            "'tsconfig.base.json', 'eslint.config.mjs') }}-"
            "${{ hashFiles('turbo.json') }}-${{ github.sha }}"
        ),
        "restore-keys": (
            "turbo-verify-v2-${{ runner.os }}-"
            "${{ hashFiles('.node-version', 'pnpm-lock.yaml', "
            "'tsconfig.base.json', 'eslint.config.mjs') }}-"
            "${{ hashFiles('turbo.json') }}-\n"
            "turbo-verify-v2-${{ runner.os }}-"
            "${{ hashFiles('.node-version', 'pnpm-lock.yaml', "
            "'tsconfig.base.json', 'eslint.config.mjs') }}-\n"
        ),
    },
}

VERIFY_CORE_JOB = {
    "name": "Core lint, typecheck, test, build",
    "runs-on": "ubuntu-24.04",
    "timeout-minutes": 20,
    "env": OWNED_ENV,
    "steps": [
        COMMON_SETUP[0],
        *COMMON_SETUP[1:],
        TURBO_CACHE_STEP,
        {
            "name": "Check formatting",
            "run": "pnpm format:check --cache --cache-strategy content --cache-location .turbo/cache/prettier-check",
        },
        {"name": "Lint", "run": "pnpm lint"},
        {"name": "Typecheck", "run": "pnpm typecheck"},
        {"name": "Review app permission probe tests", "run": "node --test scripts/review-planning-permissions.test.mjs"},
        {"name": "Unit tests", "run": "pnpm test", "env": {"CTR_DB_CORE_PARTITION": "1"}},
        {
            "name": "Planner permission probe tests",
            "run": "node --test --test-concurrency=1 scripts/planner-permission-test/probe.test.mjs scripts/planner-permission-test/workflow.test.mjs",
        },
        {"name": "Build", "run": "pnpm build"},
        {"name": "Enforce package boundaries", "run": "pnpm boundaries"},
    ],
}

# Failure checkpoint validation explicitly authorizes upload of validated regular files
# only. Neither auxiliary step can turn a failed joined-ingress step into success.
INGRESS_FAILURE_VALIDATE = {
    "name": "Validate sanitized ingress failure checkpoints",
    "id": "validate-ingress-failure",
    "if": "${{ failure() && steps.joined-ingress.outcome == 'failure' }}",
    "run": (
        'staging_dir="$(mktemp -d "$RUNNER_TEMP/ingress-validated.XXXXXXXX")"\n'
        'checkpoint="${CTR_REFERENCE_FAILURE_FILE}.${INGRESS_PROFILE}.json"\n'
        'if [ -e "$checkpoint" ] || [ -L "$checkpoint" ]; then\n'
        '  node apps/api/test/support/validate-reference-checkpoint.mjs "$checkpoint" "$staging_dir/$INGRESS_PROFILE.json"\n'
        "fi\n"
        "printf 'staging-dir=%s\\n' \"$staging_dir\" >> \"$GITHUB_OUTPUT\"\n"
    ),
}

INGRESS_FAILURE_ARCHIVE = {
    "name": "Retain sanitized ingress failure checkpoints",
    "if": "${{ failure() && steps.validate-ingress-failure.outcome == 'success' }}",
    "uses": "actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9",
    "with": {
        "name": "ingress-gating-failure-${{ github.run_id }}-${{ github.run_attempt }}-${{ env.INGRESS_PROFILE }}",
        "path": "${{ steps.validate-ingress-failure.outputs.staging-dir }}/${{ env.INGRESS_PROFILE }}.json",
        "if-no-files-found": "ignore",
        "retention-days": 3,
    },
}

DURABLE_INGRESS_JOB = {
    "name": "Durable ingress integration",
    "runs-on": "ubuntu-24.04",
    "timeout-minutes": 20,
    "env": {**OWNED_ENV, "INGRESS_PROFILE": "direct"},
    "steps": [
        *COMMON_SETUP[:3],
        {'name': 'Install dependencies and pull LocalStack',
         'run': 'timeout 120s docker pull localstack/localstack:4.2.0 &\n'
                'pull_pid=$!\n'
                'cleanup_pull() {\n'
                '  kill "$pull_pid" 2>/dev/null || true\n'
                '  wait "$pull_pid" 2>/dev/null || true\n'
                '}\n'
                'trap cleanup_pull EXIT\n'
                'pnpm install --frozen-lockfile --filter @ctr/api... --filter @ctr/queue...\n'
                'pnpm --filter @ctr/api^... build\n'
                'wait "$pull_pid"\n'
                'trap - EXIT\n'},
        {'name': 'Start and wait for LocalStack',
         'run': 'docker run -d --name '
                '"ctr-ingress-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}-${INGRESS_PROFILE}" -p '
                '127.0.0.1:4566:4566 -e SERVICES=sqs localstack/localstack:4.2.0\n'
                'for attempt in {1..60}; do\n'
                '  if curl --fail --silent --max-time 2 http://127.0.0.1:4566/_localstack/health | grep '
                '-Eq \'"sqs"[[:space:]]*:[[:space:]]*"(available|running)"\'; then\n'
                '    exit 0\n'
                '  fi\n'
                '  echo "Waiting for LocalStack ($attempt/60)"\n'
                '  sleep 1\n'
                'done\n'
                'exit 1\n'},
        {
            "name": "Local SQS contract",
            "if": "${{ env.INGRESS_PROFILE == 'direct' }}",
            "run": "pnpm --filter @ctr/queue test:contract",
            "env": {"CTR_SQS_TEST_ENDPOINT": "http://127.0.0.1:4566"},
        },
        {
            "name": "Install ingress fixture PostgreSQL binaries",
            "run": PG16_INSTALL_GUARD,
        },
        {
            "name": "Create private ingress failure directory",
            "run": (
                'failure_dir="$(mktemp -d "$RUNNER_TEMP/ingress-failure.XXXXXXXX")"\n'
                'chmod 700 "$failure_dir"\n'
                'echo "CTR_REFERENCE_FAILURE_FILE=$failure_dir/reference" >> "$GITHUB_ENV"\n'
            ),
        },
        {
            "name": "Joined durable ingress integration",
            "id": "joined-ingress",
            "run": 'pnpm --filter @ctr/api "test:integration:$INGRESS_PROFILE"',
            "env": {
                "CTR_INGRESS_INTEGRATION": "1",
                "CTR_SQS_TEST_ENDPOINT": "http://127.0.0.1:4566",
                "CTR_TEST_PG_BINDIR": "/usr/lib/postgresql/16/bin",
            },
        },
        INGRESS_FAILURE_VALIDATE,
        INGRESS_FAILURE_ARCHIVE,
        {
            "name": "Remove LocalStack",
            "if": "${{ always() }}",
            "run": (
                'name="ctr-ingress-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}-${INGRESS_PROFILE}"\n'
                'container_id="$(docker ps -aq --filter "name=^/${name}$")"\n'
                'if [ -n "$container_id" ]; then\n'
                '  docker rm -f "$container_id"\n'
                'fi\n'
            ),
        },
    ],
}

POLICY_EXAMPLES_JOB = {
    "name": "OPA policy examples",
    "runs-on": "ubuntu-24.04",
    "timeout-minutes": 15,
    "steps": [
        COMMON_SETUP[0],
        {
            "name": "Validate webhook queue module",
            "run": (
                'curl --retry 3 --retry-connrefused -fsSLo "$RUNNER_TEMP/terraform.zip" '
                "https://releases.hashicorp.com/terraform/1.14.3/terraform_1.14.3_linux_amd64.zip\n"
                'echo "178b2a602251bb68b94732aceca2cc1023d87597cb83dba92cab31b6689edb4d  '
                '$RUNNER_TEMP/terraform.zip" | sha256sum -c -\n'
                'unzip -j "$RUNNER_TEMP/terraform.zip" terraform -d "$RUNNER_TEMP/terraform-bin"\n'
                'PATH="$RUNNER_TEMP/terraform-bin:$PATH" infra/terraform/webhook-queue-validation/check.sh\n'
            ),
        },
        {
            "name": "Install OPA",
            "run": (
                'mkdir -p "$RUNNER_TEMP/opa-bin"\n'
                "curl --retry 3 --retry-connrefused -fsSL --proto '=https' --tlsv1.2 \\\n"
                '  -o "$RUNNER_TEMP/opa-bin/opa" \\\n'
                "  https://github.com/open-policy-agent/opa/releases/download/v1.12.3/opa_linux_amd64_static\n"
                'echo "4bc84eb39209026afe368b6b8a7be3574c67ca5f98d61dd32532cb38426344e0  $RUNNER_TEMP/opa-bin/opa" | sha256sum --check -\n'
                'chmod +x "$RUNNER_TEMP/opa-bin/opa"\n'
            ),
        },
        {"name": "Test policy examples", "run": 'OPA_BIN="$RUNNER_TEMP/opa-bin/opa" bash scripts/test-policies.sh\n'},
    ],
}


VERIFY_PREREQUISITES = {
    "policy-examples": POLICY_EXAMPLES_JOB,
    "verify-core": VERIFY_CORE_JOB,
    "durable-ingress": DURABLE_INGRESS_JOB,
    "durable-ingress-latency": {
        **DURABLE_INGRESS_JOB,
        "name": "Durable ingress integration (finite send latency)",
        "env": {**OWNED_ENV, "INGRESS_PROFILE": "finite-send-latency"},
    },
}


def verify_aggregate_problems(
    path: Path, job_id: str, job: dict, jobs: dict, workflow: dict
) -> list[str]:
    """Recognize only the fixed fail-closed verify aggregate and its closed prerequisites."""
    if path.name != "ci.yml" or job_id != "verify" or not _exact(job, VERIFY_AGGREGATE):
        return [f"job {job_id!r} does not match the fail-closed verify aggregate contract"]
    problems: list[str] = []
    if not _exact(workflow.get("env"), WORKFLOW_ENV):
        problems.append("verify aggregate requires the exact telemetry-only workflow env")
    if "defaults" in workflow:
        problems.append("verify aggregate does not permit workflow defaults")
    for need, expected in VERIFY_PREREQUISITES.items():
        dependency = jobs.get(need)
        if not isinstance(dependency, dict):
            problems.append(f"verify prerequisite {need!r} is missing or invalid")
            continue
        if any(
            key in dependency
            for key in ("if", "continue-on-error", "strategy", "uses", "needs", "defaults", "container")
        ):
            problems.append(f"verify prerequisite {need!r} has unsupported job controls")
        if need == "verify-core" and "services" in dependency:
            problems.append(
                "verify-core must not declare service containers (localstack moved to durable-ingress)"
            )
        steps = dependency.get("steps")
        if not isinstance(steps, list) or not steps:
            problems.append(f"verify prerequisite {need!r} has no steps")
            continue
        if need in ("durable-ingress", "durable-ingress-latency"):
            if len(steps) < 3 or not _exact(steps[-3], INGRESS_FAILURE_VALIDATE):
                problems.append(
                    f"{need} prerequisite is missing its exact failure checkpoint validation step"
                )
            if not _exact(steps[-2], INGRESS_FAILURE_ARCHIVE):
                problems.append(
                    f"{need} prerequisite is missing its exact failure checkpoint archive step"
                )
        # Exact comparison includes every step's position, condition, command and environment.
        # Only the direct profile runs the SQS contract; both profiles must run their own tests.
        if dependency.keys() != expected.keys():
            problems.append(f"verify prerequisite {need!r} has altered job keys")
        for key, value in expected.items():
            if not _exact(dependency.get(key), value):
                problems.append(f"verify prerequisite {need!r} has altered {key}")
    return problems
