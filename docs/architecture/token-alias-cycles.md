# Offline token alias cycle comparison

`compareTokenAliasCycles` is an internal `@ctr/evidence` helper that compares
caller-normalized design token inventories across two revisions. It detects new
cyclic components without requiring a component usage. Each theme is an isolated,
exact-name graph; each token has at most one alias to an exact key in that theme.
The helper does not parse source files or infer token syntax, inheritance, fallback,
or cross-theme references.

For a theme to be compared, it must exist and be marked complete in both revisions.
Unresolved aliases do not form confirmed cycles. Cycles are identified by their
sorted member keys and theme name, so unchanged components do not produce a new
diagnostic even if inventory ordering changes. A diagnostic includes the after
theme's source file and cycle member keys. `downstreamAliases` separately lists
defined tokens whose alias chains enter the cycle; those keys are not cycle members.
Diagnostics are sorted deterministically by theme and member keys.

The helper accepts at most 500 themes and 20,000 tokens per revision, labels of at
most 1,024 characters, and one million total label characters. Duplicate themes or
keys, malformed labels and oversized inputs throw without returning partial results.
Traversal is iterative and bounded by the inventory limits. Inputs are not mutated,
and the helper performs no I/O.

This is static graph evidence only. It returns diagnostics, not findings or
provenance, and does not establish that an inventory is truly complete. A trusted
runtime must authenticate and bind both revisions, verify completeness, execute the
pinned helper offline or in a sandbox, and correlate results before mapping
independent evidence to at most `static_tool`. Rendering, component usage, CSS
parsing, live repository access and visual correctness are outside the supported
subset.
