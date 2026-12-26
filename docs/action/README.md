# Companion Action: ecosystem examples

These examples show the known safe-default Action scaffold alongside ordinary CI
commands for Node, Python, Go, Java and Rust. Main already documents the Action's
safe defaults and release process, but has no ecosystem workflows. The Action is
maintained in a separate, currently private repository; access must be enabled
before a workflow can use it. The pinned commit below is the accepted manifest
baseline, not a verified public release. See the [release policy](../releases.md#companion-github-action).

**Status:** these are dry-run examples, not evidence-upload integrations. The
baseline defaults to `dry-run: 'true'`, `tools: 'none'`, and `evidence-tiers: '0'`.
The customer-CI runner and Action upload integration are not available in this
checkout. The engine endpoint currently accepts only raw SARIF and is not enabled
by default; it does not accept JUnit, coverage or JSON uploads. See the
[upload boundary](../architecture/evidence-uploads.md). Do not treat a successful
Action step as proof that evidence was collected, uploaded, or used in a review.

Copy one complete block to `.github/workflows/ctr-example.yml` in a repository
matching the stated prerequisites. These examples use the tools already on the
GitHub-hosted Ubuntu image; projects with different toolchain versions or build
commands must adapt them. They use `pull_request`, read-only repository permissions,
and no explicitly configured secrets or OIDC token. Checkout uses the automatic read-only
repository token; `persist-credentials: false` keeps its Git authentication from
later test steps. Never use `pull_request_target` to run untrusted PR code with
elevated credentials. Pin and review updates to Actions and toolchains
according to your organization's policy. Standard test failures fail the job and
prevent the subsequent Action step from running.

## Node

Requires a root `package.json` with a `test` script and an npm lockfile.

```yaml
name: CTR Node example
on: [pull_request]
permissions:
  contents: read
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - name: Run tests
        run: |
          npm ci
          npm test
      - name: CompleteTech Review dry run
        uses: CompleteTech-Review/completetech-review-action@022450e355b1c3f33ba0f56c5d283c0cc0f5b7a6
```

## Python

Requires a root `tests` directory of standard-library `unittest` tests requiring no
third-party packages. Discovery matches `test*.py` files and requires an
`__init__.py` in `tests` and each nested test directory. The repository root is
the import top level, so tests can use package-relative imports. For a different
layout, use your project's test command.

```yaml
name: CTR Python example
on: [pull_request]
permissions:
  contents: read
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - name: Run tests
        run: |
          python3 -m unittest discover -s tests -t .
      - name: CompleteTech Review dry run
        uses: CompleteTech-Review/completetech-review-action@022450e355b1c3f33ba0f56c5d283c0cc0f5b7a6
```

## Go

Requires a root Go module with tests.

```yaml
name: CTR Go example
on: [pull_request]
permissions:
  contents: read
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - name: Run tests
        run: |
          go test ./...
      - name: CompleteTech Review dry run
        uses: CompleteTech-Review/completetech-review-action@022450e355b1c3f33ba0f56c5d283c0cc0f5b7a6
```

## Java

Requires a root Maven `pom.xml` and tests.

```yaml
name: CTR Java example
on: [pull_request]
permissions:
  contents: read
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - name: Run tests
        run: |
          mvn --batch-mode test
      - name: CompleteTech Review dry run
        uses: CompleteTech-Review/completetech-review-action@022450e355b1c3f33ba0f56c5d283c0cc0f5b7a6
```

## Rust

Requires a root Cargo project or workspace.

```yaml
name: CTR Rust example
on: [pull_request]
permissions:
  contents: read
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - name: Run tests
        run: |
          cargo test --workspace
      - name: CompleteTech Review dry run
        uses: CompleteTech-Review/completetech-review-action@022450e355b1c3f33ba0f56c5d283c0cc0f5b7a6
```
