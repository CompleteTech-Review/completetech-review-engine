# APIShield cookie override corpus v1

The 12 synthetic OpenAPI pairs in
`fixtures/evaluation/cookie-override-contract-corpus-v1/corpus.json` carry
independent status and diagnostic labels for
[`compareOpenApiCookieContract`](../architecture/openapi-cookie-contract.md).
Run the replay from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/cookie-override-contract-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

## New obligations

| Path        | Method  | Cookie    | Why the caller now needs it                                                    |
| ----------- | ------- | --------- | ------------------------------------------------------------------------------ |
| `/orders`   | `get`   | `sid`     | GET inherits the strengthened path declaration.                                |
| `/orders`   | `patch` | `sid`     | PATCH changes its override to required while POST changes its own to optional. |
| `/baskets`  | `put`   | `cart`    | PUT strengthens an inherited default despite an operation ID change.           |
| `/baskets`  | `put`   | `region`  | The same PUT also strengthens an explicitly optional cookie.                   |
| `/profile`  | `get`   | `sid`     | Removing the local exception exposes the unchanged path requirement.           |
| `/settings` | `patch` | `session` | The local exception for `Session` leaves lowercase `session` required.         |
| `/search`   | `get`   | `sid`     | A same-name query parameter leaves the new inherited cookie in effect.         |

Four complete comparisons are clean. The corrected orders head keeps the path
requirement and makes the cookie optional on all three methods. The other
controls change only query requiredness, rename only an operation ID, or add a
method and move an operation to a new path while retaining its ID.

## Local results

The replay matches full `new-required-cookie` diagnostics one to one within each
pair, including the exact path, lowercase method, case-sensitive cookie name,
location and `static_tool` evidence level. Across nine complete pairs (five seeded
and four clean), seven findings matched, with zero extras and zero misses.
**Precision was 7/7 reported findings (100%) and recall was 7/7 labeled
obligations (100%).**

Three inconclusive comparisons contribute to neither denominator nor the clean
count. Duplicate path cookies in the earlier document, duplicate operation
cookies in the later document, and an unsupported reference each produce only
`inconclusive`. The duplicate operation case also checks that an otherwise
reportable sibling finding is suppressed.

Two negative controls move the GET finding on `/orders` to POST or PATCH. POST
is exempt and PATCH already has its own finding. Both transfers preserve two
observations but score one match, one extra and one miss.

These results cover only the local synthetic inputs and the helper's supported
subset. External corpus evaluation, an APIShield quality floor and release
gating remain with the evaluation and release owners.
