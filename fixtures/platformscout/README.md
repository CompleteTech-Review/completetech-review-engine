# PlatformScout offline compatibility fixture

This fixture normalizes prerecorded, fictional operating-system and toolchain observations for
issue #122. It uses Node's standard library and runs on the repository's pinned Node 24.22.3
without installing packages.

Run the fixture and its tests from this directory.

```sh
node normalize.mjs observations.json
node --test normalize.test.mjs
```

Each input row describes an operating system and version, an architecture, a toolchain and version,
and the capability being observed. Labels normalize to lowercase ASCII words joined by hyphens.
Versions are trimmed and kept as case-sensitive tokens. Rows with the same six normalized fields
are grouped, and the output sorts the groups lexicographically by those fields.

The input statuses are `supported`, `unsupported`, and `unknown`. Each output row retains its
distinct observed statuses. A determinate observation takes precedence over `unknown`. Both
`supported` and `unsupported` on the same target produce `conflicting`. Targets absent from the
input remain absent from the output. Invalid inputs exit with a diagnostic and no JSON output.

The output marks the data as synthetic, sets the evidence ceiling to `static_tool`, and reports
that CI evidence is absent. The tests compare the full output with `expected.json`. Issue #122
acceptance still requires the shared-runtime manifest, Tier 0 and enhanced evidence integration,
interview rubric, and measured evaluation floor tracked by #540 through #545.
