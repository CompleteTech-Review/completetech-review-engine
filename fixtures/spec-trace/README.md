# SpecTrace requirement traceability fixture

From this directory, run the comparison and its tests with Node.js 24.22.3.

```sh
node compare.mjs
node --test compare.test.mjs
```

`library-holds.json` pairs fictional library book-hold requirements with observed trace links.
Each requirement defines one or more acceptance criterion IDs. A link counts when both IDs match
the same requirement definition exactly, including case. Repeated links count once. Duplicate
requirement IDs and duplicate criterion IDs within a requirement are input errors.

The report sorts requirement IDs and criterion pairs. `requirements.referenced` counts an ID
even when its only link names an unknown criterion. `criteria.unlinked` lists defined criteria
without an exact link. `criteria.unresolved` gives the reason each observed link could not resolve.

The sample has two linked criteria, three unlinked criteria, and two unresolved links. It flags
the expiry requirement as missing and the renewal requirement as unknown. The hold requirement
lacks a link for `AC-DUPLICATE`. Its link to `AC-ORDER` is unresolved because that criterion
belongs to the queue requirement.

This fixture measures trace structure for Review Engine #109. Product behavior, runtime evidence,
and the evaluation floor need their own acceptance evidence.
