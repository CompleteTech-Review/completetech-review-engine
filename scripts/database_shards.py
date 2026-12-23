"""Reviewed, exact policy for the required sharded database execution jobs.

Expectations are committed constants from the reviewed CI contract, never inferred
from the candidate workflow. Added keys are rejected as well as altered values.
"""

from ci_route import ROUTE_JOB, ROUTE_NEED, RUNS_ON

WORKFLOW_ENV = {"NEXT_TELEMETRY_DISABLED": "1", "TURBO_TELEMETRY_DISABLED": "1"}
DATABASE_ENV = {
    "DATABASE_URL": "postgres://ctr:ctr@localhost:5432/ctr",
    "DB_TESTS_REQUIRED": "1",
}
OWNED_ENV = {"NODE_COMPILE_CACHE": "/tmp/ctr-node-compile-cache"}
# Every database job runs where the route job sends the ctr-db pool (scripts/ci_route.py).
DATABASE_NEEDS = ROUTE_NEED
DATABASE_RUNS_ON = RUNS_ON["ctr-db"]
PG16_INSTALL_GUARD = (
    "if [ ! -x /usr/lib/postgresql/16/bin/initdb ] "
    "|| [ ! -x /usr/lib/postgresql/16/bin/postgres ] "
    "|| [ ! -f /usr/share/postgresql/16/extension/btree_gist.control ] "
    "|| ! command -v setpriv >/dev/null 2>&1; then\n"
    "  sudo apt-get update\n"
    "  sudo apt-get install -y postgresql-16 postgresql-contrib util-linux\n"
    "fi\n"
)
SERVICE = {"postgres": {
    "image": "postgres:16-alpine",
    "env": {"POSTGRES_USER": "ctr", "POSTGRES_PASSWORD": "ctr", "POSTGRES_DB": "ctr"},
    "ports": ["5432:5432"],
    "options": '--health-cmd "pg_isready -U ctr -d ctr" --health-interval 5s '
               '--health-timeout 5s --health-retries 12',
}}
COMMON_BOOTSTRAP = [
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
        "with": {"node-version-file": ".node-version", "package-manager-cache": False},
    },
    {"name": "Install dependencies", "run": "pnpm install --frozen-lockfile"},
]
SETUP = COMMON_BOOTSTRAP + [
    {
        "name": "Install disposable fixture PostgreSQL binaries",
        "run": PG16_INSTALL_GUARD
               + 'echo "CTR_TEST_PG_BINDIR=/usr/lib/postgresql/16/bin" >> "$GITHUB_ENV"\n',
    },
    {
        "name": "Make the disposable CI database non-durable",
        "run": 'psql "postgres://ctr:ctr@localhost:5432/ctr" -v ON_ERROR_STOP=1 '
               "-c 'ALTER SYSTEM SET fsync = off' "
               "-c 'ALTER SYSTEM SET synchronous_commit = off' "
               "-c 'ALTER SYSTEM SET full_page_writes = off' "
               "-c 'SELECT pg_reload_conf()'",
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
OWNED_SETUP = COMMON_BOOTSTRAP + [
    {
        "name": "Install disposable fixture PostgreSQL binaries",
        "run": PG16_INSTALL_GUARD,
    },
    {
        "name": "Build database verification dependencies",
        "run": "pnpm --filter @ctr/db^... -r build",
    },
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


def owned_failure_archive(index: int) -> dict:
    """Return the exact auxiliary failure archive step for owned shard `index`."""
    artifact_prefix = (
        "owned-database-failure" if index == 1 else f"owned-database-shard-{index}-failure"
    )
    return {
        "name": "Retain failed owned database evidence",
        "if": "${{ failure() }}",
        "uses": "actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9",
        "with": {
            "name": f"{artifact_prefix}-${{{{ github.run_id }}}}-${{{{ github.run_attempt }}}}",
            "path": "${{ runner.temp }}/owned-db-verification/",
            "if-no-files-found": "warn",
            "retention-days": 1,
        },
    }


OWNED_DATABASE_FAILURE_ARCHIVES = {
    "database-owned": owned_failure_archive(1),
    "database-owned-2": owned_failure_archive(2),
}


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


def _check_job_exact(jobs: dict, job_id: str, expected: dict, label: str) -> list[str]:
    problems = []
    candidate = jobs.get(job_id)
    if not isinstance(candidate, dict):
        return [f"{label} {job_id!r} is missing or invalid"]
    if candidate.keys() != expected.keys():
        problems.append(f"{label} {job_id!r} has altered job keys")
    for key, value in expected.items():
        if not _exact(candidate.get(key), value):
            problems.append(f"{label} {job_id!r} has altered {key}")
    return problems


def route_job_problems(jobs: dict) -> list[str]:
    """Require the exact, unconditional route job that the database and verify jobs need."""
    if not _exact(jobs.get(ROUTE_NEED), ROUTE_JOB):
        return [f"route job {ROUTE_NEED!r} is missing or does not match the exact route contract"]
    return []


def database_shard_problems(jobs: dict, workflow: dict) -> list[str]:
    """Reject any change to the explicit shard/setup/smoke/owned contract, failing closed."""
    problems = []
    if not _exact(workflow.get("env"), WORKFLOW_ENV):
        problems.append("database shards require the exact telemetry-only workflow env")
    if "defaults" in workflow:
        problems.append("database shards do not permit workflow defaults")
    problems.extend(route_job_problems(jobs))
    for index, job_id in enumerate(("database-work", "database-work-2"), 1):
        expected = {
            "name": ("Database migration execution" if index == 1
                     else "Database migration execution (shard 2/2)"),
            "needs": DATABASE_NEEDS,
            "runs-on": DATABASE_RUNS_ON,
            "timeout-minutes": 10,
            "services": SERVICE,
            "steps": SETUP + [{
                "name": "Run migration tests",
                "run": f"pnpm --filter @ctr/db test --maxWorkers=2 --shard={index}/2",
                "env": DATABASE_ENV,
            }] + (SMOKE_TAIL if index == 1 else []),
        }
        problems.extend(_check_job_exact(jobs, job_id, expected, "database shard"))
    for index, job_id in enumerate(("database-owned", "database-owned-2"), 1):
        expected = {
            "name": ("Owned database verification" if index == 1
                     else "Owned database verification (shard 2/2)"),
            "needs": DATABASE_NEEDS,
            "runs-on": DATABASE_RUNS_ON,
            "timeout-minutes": 20,
            "env": OWNED_ENV,
            "steps": OWNED_SETUP + [
                {
                    "name": (
                        "Run all seven owned PostgreSQL verification phases (shard 1/2)"
                        if index == 1
                        else "Run owned PostgreSQL verification suite (shard 2/2)"
                    ),
                    "env": {"CTR_TEST_PG_BINDIR": "/usr/lib/postgresql/16/bin"},
                    "run": (
                        'install -d -m 700 "$RUNNER_TEMP/owned-db-verification"\n'
                        'pnpm --filter @ctr/db verify:owned --temp-root /tmp '
                        f'--archive-dir "$RUNNER_TEMP/owned-db-verification" --shard {index}/2\n'
                    ),
                },
                OWNED_DATABASE_FAILURE_ARCHIVES[job_id],
            ],
        }
        problems.extend(_check_job_exact(jobs, job_id, expected, "owned database shard"))
    return problems
