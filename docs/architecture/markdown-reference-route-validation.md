# Markdown reference validation from publication routes

`resolveMarkdownReferenceRouteValidation` connects renderer-normalized reference
uses and definitions to `resolveMarkdownRedirectChains`. Labels match
case-sensitively within the exact repository document path. Each referenced
definition document must have exactly one supplied publication route; route
inventories may map that route to a repository file with a different path. The
definition destination resolves relative to that publication route, follows the
supplied redirect inventory, and checks the final mapped file and its renderer
anchor inventory. Existing file-relative reference validation remains available
through `validateMarkdownReferenceTargets`.

Definitions supply destinations after Markdown syntax and character entity
decoding. Percent escapes in paths and fragments must remain encoded: the route
resolver percent-decodes each component once. For example, a destination
fragment `%2520` is checked as the literal anchor text `%20`, not as a space.
Callers must not pre-decode fragments.

Each target diagnostic identifies the affected use location and the definition
location, so repeated uses can be traced to one invalid or redirected
definition. Missing, ambiguous and incomplete reference inventories retain the
reference resolver's per-use diagnostics. An incomplete route inventory is
reported according to the redirect resolver's unresolved-inventory behavior.
Inputs and inventories remain caller-supplied and bounded by the underlying
validators. This helper does not parse Markdown, infer routes, fetch external
resources, or prove source provenance or deployment state.
