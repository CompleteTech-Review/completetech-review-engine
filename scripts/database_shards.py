"""Reviewed, exact policy for the two required database execution jobs.

Expectations are committed constants from the reviewed CI contract, never inferred
from the candidate workflow. Added keys are rejected as well as altered values.
"""

WORKFLOW_ENV = {"NEXT_TELEMETRY_DISABLED": "1", "TURBO_TELEMETRY_DISABLED": "1"}
DATABASE_ENV = {
    "DATABASE_URL": "postgres://ctr:ctr@localhost:5432/ctr",
    "DB_TESTS_REQUIRED": "1",
}
SERVICE = {"postgres": {
    "image": "postgres:16-alpine",
    "env": {"POSTGRES_USER": "ctr", "POSTGRES_PASSWORD": "ctr", "POSTGRES_DB": "ctr"},
    "ports": ["5432:5432"],
    "options": '--health-cmd "pg_isready -U ctr -d ctr" --health-interval 5s '
               '--health-timeout 5s --health-retries 12',
}}
SETUP = [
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
        "uses": "actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1",
        "with": {"node-version-file": ".node-version", "package-manager-cache": False},
    },
    {"name": "Install dependencies", "run": "pnpm install --frozen-lockfile"},
    {
        "name": "Install disposable fixture PostgreSQL binaries",
        "run": 'sudo apt-get update\n'
               'sudo apt-get install -y postgresql-16 postgresql-contrib util-linux\n'
               'echo "CTR_TEST_PG_BINDIR=/usr/lib/postgresql/16/bin" >> "$GITHUB_ENV"\n',
    },
    {
        "name": "Provision shared database extension",
        "run": 'psql "postgres://ctr:ctr@localhost:5432/ctr" -v ON_ERROR_STOP=1 '
               "-c 'CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public'",
    },
    {
        "name": "Check migration inventory before tests",
        "run": "pnpm --filter @ctr/db exec tsx test/support/catalog-baseline.ts --inventory",
    },
    {"name": "Build database test dependencies", "run": "pnpm --filter @ctr/db^... -r build"},
    {
        "name": "Verify database shard discovery and synthetic dispatch",
        "run": "node --test scripts/database-shards.test.mjs",
    },
]
SMOKE_TAIL = [
    {
        "name": "Check committed migration catalog",
        "run": "pnpm --filter @ctr/db exec tsx test/support/catalog-baseline.ts --check",
    },
    {"name": "Idempotency audit", "run": "pnpm idempotency:audit", "env": DATABASE_ENV},
    {
        "name": "Run migration CLI",
        "run": "pnpm db:migrate",
        "env": {"DATABASE_URL": "postgres://ctr:ctr@localhost:5432/ctr"},
    },
    {
        "name": "Load billing fixtures (proves insertion)",
        "run": 'pnpm db:fixtures --target ci > "$RUNNER_TEMP/billing-fixtures-load.log"\n'
               'cat "$RUNNER_TEMP/billing-fixtures-load.log"\n'
               '# Matches only a positive insert count, so the first load must insert rows.\n'
               "grep -E 'billing fixtures loaded in schema public \\(ci target\\): "
               "[1-9][0-9]* row\\(s\\) inserted' "
               '"$RUNNER_TEMP/billing-fixtures-load.log"\n',
        "env": {"DATABASE_URL": "postgres://ctr:ctr@localhost:5432/ctr"},
    },
    {
        "name": "Confirm billing fixtures are idempotent",
        "run": 'pnpm db:fixtures --target ci > "$RUNNER_TEMP/billing-fixtures-rerun.log"\n'
               'cat "$RUNNER_TEMP/billing-fixtures-rerun.log"\n'
               "grep -q 'billing fixtures already present in schema public (ci target): "
               "0 row(s) inserted' "
               '"$RUNNER_TEMP/billing-fixtures-rerun.log"\n',
        "env": {"DATABASE_URL": "postgres://ctr:ctr@localhost:5432/ctr"},
    },
]


def _exact(actual: object, expected: object) -> bool:
    """Preserve YAML scalar types (True must not equal 1, for example)."""
    if type(actual) is not type(expected):
        return False
    if isinstance(expected, dict):
        return actual.keys() == expected.keys() and all(
            _exact(actual[key], value) for key, value in expected.items()
        )
    if isinstance(expected, list):
        return len(actual) == len(expected) and all(map(_exact, actual, expected))
    return actual == expected


def database_shard_problems(jobs: dict, workflow: dict) -> list[str]:
    """Reject any change to the explicit shard/setup/smoke contract, failing closed."""
    problems = []
    if not _exact(workflow.get("env"), WORKFLOW_ENV):
        problems.append("database shards require the exact telemetry-only workflow env")
    if "defaults" in workflow:
        problems.append("database shards do not permit workflow defaults")
    for index, job_id in enumerate(("database-work", "database-work-2"), 1):
        expected = {
            "name": ("Database migration execution" if index == 1
                     else "Database migration execution (shard 2/2)"),
            "runs-on": "ubuntu-24.04",
            "timeout-minutes": 10,
            "services": SERVICE,
            "steps": SETUP + [{
                "name": "Run migration tests",
                "run": f"pnpm --filter @ctr/db test --maxWorkers=2 --shard={index}/2",
                "env": DATABASE_ENV,
            }] + (SMOKE_TAIL if index == 1 else []),
        }
        candidate = jobs.get(job_id)
        if not isinstance(candidate, dict):
            problems.append(f"database shard {job_id!r} is missing or invalid")
            continue
        if candidate.keys() != expected.keys():
            problems.append(f"database shard {job_id!r} has altered job keys")
        for key, value in expected.items():
            if not _exact(candidate.get(key), value):
                problems.append(f"database shard {job_id!r} has altered {key}")
    return problems
