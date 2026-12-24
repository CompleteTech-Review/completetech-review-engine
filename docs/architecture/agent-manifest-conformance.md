# Specialist manifest conformance

Refs #790 (`CTR-E12-F01-T04`), #236, CTR-REQ-024 and CTR-REQ-043.

The original Product Spec v1.2 §6 and §6A are unavailable. This is a bounded
engineering check against the existing [V1 replacement contract](agent-manifest-contract.md),
not verification of those original sections. The original-source import remains
open under #236.

The direct children of `schemas/specialists` form the complete versioned
specialist declaration inventory. Each canonical catalog key must have exactly
one regular file, `agent-<key>.v1.json`; every other directory entry is rejected.
CI's core test loads every file, validates the unchanged JSON value against both
the published JSON Schema and the runtime V1 parser, and checks that its key,
name, and single discipline identifier match the corresponding canonical catalog
entry. Catalog cardinality and uniqueness are checked, and existing planning and
number-to-key tests independently bind the catalog to the approved plan and
stable specialist IDs. A change in the catalog therefore needs a deliberate,
consistent change to the baseline and the inventory. The examples directory is
checked separately and does not count toward this inventory.

The test executes in `pnpm test`, including the `verify-core` CI job. Turbo's
core test inputs include `schemas/**`, so specialist changes invalidate its test
cache. Run locally with `ct-ci run -- pnpm --filter @ctr/core test`.
Tests use synthetic declarations to exercise missing and extra files, invalid
JSON, symlinks, invalid schema values, mismatched identities and disciplines,
swapped or duplicated declarations, and invalid catalogs. Existing example,
contract and parser-drift tests remain in place.

A passing inventory is evidence of syntactic conformance and catalog identity,
not executable review capability or the correctness of a declaration's scope.
References, tools, presets, workflows, budgets and fusion eligibility in these
files are declarations: they do not activate tools, resolve dependencies, grant
permissions, demonstrate actual attribution or satisfy evaluation floors. Full
runtime and integrated outcomes require their own acceptance evidence.
