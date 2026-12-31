# Offline OpenAPI server default resolution

`compareOpenApiServerDefaultResolution(before, after)` compares the declared
default server URL for each retained operation in two caller-decoded documents.
For example, a region can switch from one allowed value to another while the
enum and URL template stay the same. The
[literal prefix comparison](openapi-server-path-prefix.md) excludes templates.

## Selection and comparison

Match exact path and lowercase method independently of `operationId`. On each
side, take the first entry of the nearest declared `servers` list, looking at
the operation, then the path item, then the document. Only an absent field
inherits. An empty list, missing effective list or invalid first entry makes
the comparison inconclusive. Later entries, masked lists and servers used only
by added or removed operations are bounded but never expanded.

Replace every occurrence of each case-sensitive `{name}` with its declared
string default. Compare the resulting strings exactly, including any explicit
port or root slash. Reordering the list can change the first server. Equal
expansions produce no finding even when templates differ.

Each difference produces one `server-default-url-changed` diagnostic with the
operation path, method, `changedDefaultNames` and `static_tool` evidence ceiling.
For identical templates the names are the sorted, distinct placeholders whose
defaults changed. Unused variables never contribute names. Different templates
yield an empty name list because variable identities may have changed. Results
omit server URLs, replacement values, enum contents and descriptions. Order is
lexical by path, then `get`, `put`, `post`, `delete`, `options`, `head`, `patch`,
`trace`.

## Supported subset and limits

- OpenAPI 3.0.x and 3.1.x documents contain `openapi`, `paths` and optional
  `info` (object) and `servers` (array). Path keys start with a slash and use ASCII
  letters, digits or `_./{}~-`. Path items contain methods, optional `servers`
  and optional `parameters` arrays. Operations allow `servers`, `parameters`,
  object `responses` and string `operationId` (up to 128 characters). Contents
  of info, parameters and responses are opaque.
- A selected server contains `url`, optional `variables` and optional string
  `description`. Each declared variable has a name matching
  `[A-Za-z_][A-Za-z0-9_-]{0,127}`, a required default, optional string
  description and optional nonempty enum containing its default. All defaults
  and enum members are nonempty strings of ASCII letters, digits or `._~-`.
  Only the default expansion is checked as a URL.
- Templates begin with literal `https://`. The expansion must fit 512 characters
  and have a lowercase DNS-style host (at most 253 characters, 63 per label), optional
  port from 1 through 65535 without leading zeros, and an empty path, a single
  slash or slash-separated nonempty segments using the default alphabet.
  Dot segments, credentials, escapes, queries, fragments, nested placeholders
  and URI template operators are unsupported.
- Unsupported structure, unknown fields at interpreted levels, references there,
  malformed bindings or a failed expansion on either side replace all findings
  with a single `inconclusive` diagnostic. Each input is bounded to 20,000
  visited values, depth 12, 1,000 entries per container and 512 UTF-16 units
  per string or key. Oversized, cyclic or non-JSON data throws
  `invalid or oversized input`. Supply plain decoded objects and dense arrays.
  The caller owns duplicate-key checks, completeness and revision provenance.

`complete` covers this subset only. The first entry is a comparison convention.
Actual clients may choose other servers or supply different values. The helper
does no network or reference resolution and makes no runtime or compatibility
claim. The [APIShield review contract](apishield-review.md) already sets
the evidence ceiling without CI. Pinned Tier 0 execution and trusted normalization
remain with the evidence team under #373. This internal helper changes no
package exports, sandbox, manifest or UI and implies no test, drill or load run.
