# Nested Radon report admission

`admitRadonNestedReport` is an internal adapter for caller-decoded Radon data. Its
admitted subset uses `kind`, `name`, explicit start and end coordinates, an integer
complexity score, and optional nested `entries`. Supported kinds are `function`,
`class`, `method`, and `closure`. A class's own complexity is validated but never
reported as a method; its children are traversed. Qualified names retain enclosing
class and function names, so methods with the same name in different classes remain
distinct.

The adapter accepts at most 5,000 files and 100,000 entries, with a maximum nesting
depth of 32. Coordinates and scores are validated; missing ranges are rejected.
Identical observations at the same qualified name and coordinates collapse, while
a different score for that identity rejects the report as conflicting. Per-file
parse errors remain parse errors. The resulting complete file inventory is passed
to `projectRadonComplexity`, which applies the caller threshold and changed-line
classification and returns `static_tool` evidence.

This module does not execute Radon, parse Python, infer coordinates, authenticate
the tool version, or establish that decoded output is complete or faithful to a
particular Radon release. The caller must provide decoded data and pinned version
context. Sandbox execution and integration remain unverified; the evidence produced
here is static tool evidence only.
