# i18next array and numeric object shifts

`compareI18nextObjectArrayShift` checks whether a retained translation call lost
the container it requires in a target locale. A resource can change from an
array to an object with keys such as `"0"` and `"1"` while a lookup for the
first title still reaches a string. The helper checks those two contracts
separately. It is internal to `@ctr/evidence` and performs no I/O.

## Inputs

Supply `before` and `after` snapshots of the target, each with two inventories.

- Each `resources` entry supplies an exact `locale` and `namespace`, a `file`
  reference, a decoded `tree`, and two required booleans. `complete` covers
  the namespace inventory. `fallbackComplete` means the caller has accounted
  for fallback policy when supplying this tree, including known absence of
  fallback. Use `false` when that information is partial.
- Each `callSites` entry supplies the same scope, a stable `id`, a `sourceRef`
  such as `summary.ts:9`, and the contract below. A site is retained when its
  locale, namespace, ID, paths and expectation are identical across snapshots.
  Its file or line may move. New, removed and retargeted calls are excluded.
  Changing an array consumer to an object consumer alongside the resource
  is a coordinated migration and produces no shift diagnostic.

`containerPath` locates the sequence within the namespace. `readPath` starts at
that container. Supply exact segments, preserving literal periods, colons,
empty keys and numeric spelling. A number indexes an array and a string names
an own object property. For example, with `containerPath: ['panel', 'steps']`
the caller can declare these contracts.

| `expectedContainer` | `readPath`       | Consumer requirement                                           |
| ------------------- | ---------------- | -------------------------------------------------------------- |
| `array`             | `[]`             | The return value must be a true array.                         |
| `object`            | `[]`             | The return value must be a numeric object.                     |
| `array`             | `[0, 'title']`   | Index zero of an array must contain a scalar title.            |
| `object`            | `['0', 'title']` | The object's exact property `"0"` must contain a scalar title. |
| `either`            | `['0', 'title']` | The textual path must reach a string through either shape.     |

Only `either` permits a textual first segment to address an array index at
the declared boundary. It requires a nonempty `readPath`. All subsequent
segments retain their exact types. The helper never splits keys or derives
expectations from numeric spelling.

## Results and limits

A numeric object has at least one own property and all its keys are canonical
decimal array indices from `0` through `4294967294`. Gaps are allowed. Empty
objects, mixed keys and spellings such as `01`, `-1` and `1.0` are outside this
comparison. A missing container, a scalar replacing a container or an already
unsatisfied contract cannot establish a new array/object shift.

- `diagnostics` reports `array-to-object` or `object-to-array` when the old
  container met the explicit requirement and the new one changed kind.
  A scalar read must have reached a string before the change.
- `textualLookups` records `preserved` or `lost` for previously resolving
  `either` reads across a shift. Only structural reachability is checked.
- `inconclusive` records the affected sites when either resource inventory is
  absent, incomplete or lacks complete fallback evidence. Other scopes remain
  independent. No locale or namespace is substituted.

Each list is sorted by locale, namespace and site ID in code unit order.
Results retain the structural contract, both site references (`sourceRef` is
current) and available file references. Translation values never appear.
Callers must supply trustworthy metadata and keep text out of reference
labels. Paths and references may themselves be sensitive.

Each snapshot permits 512 resources, 5,000 sites and one million path
characters. One result per retained site keeps output below the 20,000
diagnostic ceiling. Labels allow 256 characters, file and source references
and individual keys allow 1,024, and the combined path allows 32 segments.
Each namespace tree has a plain object root, plain objects, dense arrays and
string leaves. It permits 20,000 nodes, depth 32, one million characters
including keys and indices, and 100,000 characters per string value.
Malformed inputs, duplicate identities, accessors on required fields, sparse
arrays, symbols, cycles and shared containers within a tree throw.

The fixed validator version is `1.0.0` and the evidence ceiling is `static_tool`.
The caller owns extraction, normalization, retention IDs and provenance.
Dynamic keys, separator parsing, plural and context expansion, runtime fallback,
array joining and translation quality are unsupported. The helper never runs
i18next. It has no package entry point export, sandbox, manifest or UI wiring,
and supplies no evidence of runtime or CI execution.
