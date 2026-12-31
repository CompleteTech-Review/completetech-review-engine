# Response enum growth corpus v1

This versioned synthetic corpus evaluates only newly permitted string values on a retained top-level property of an exact retained OpenAPI operation `(path, method)` and response status. Each case stores independent expected diagnostics, including sorted added values, their exact count, and `static_tool` evidence attribution. A value is positive only when it appears in the after enum and not in the before enum for that same property and response.

Cases include independent path, method and status matches; reused property names; multiple changed properties and values in one response; enum order permutations; narrowing; newly added properties and statuses; and an unsupported retained schema. Unsupported comparisons are counted as unknown and excluded from precision and recall. Request validation, status additions, compatibility claims and non-JSON response content are outside the labels.

Run the replay locally from the repository root:

```sh
pnpm --filter @ctr/evidence exec vitest run test/response-enum-growth-corpus.test.ts --maxWorkers=1
```

The test compares complete diagnostics against the stored labels, then reports precision and recall across determinate cases. Its scoring checks also verify that deleting a labeled positive or adding an unlabeled finding fails exact evaluation.
