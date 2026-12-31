# i18next nested expansion budget

`compareI18nextExpansionBudget` estimates nested substitution occurrences for
explicitly requested resource keys in two caller supplied revisions. Each
revision is a complete, caller normalized graph of resource identities: locale,
namespace, and the exact key path. An edge is one occurrence, so repeated
references and both branches of a reused diamond contribute independently.

The estimate is the number of nested references reached below the requested
key; the requested key itself is not counted. Memoized per-key totals are
saturated at `budget + 1`, which distinguishes values at or below the threshold
from values above it without expanding large totals. A newly exceeded result
requires a checked estimate at or below the budget in base and above it in head.
Its stable path identifies an occurrence that contributes to the head total.

Cycles, reachable dynamic references, and reachable unresolved targets make a
requested key uncertain and suppress its crossing result. Other roots remain
independently estimable. Inputs are bounded by
`I18NEXT_EXPANSION_BUDGET_LIMITS`; duplicate key declarations and duplicate
requested roots are invalid, while duplicate edges are meaningful occurrences.
The helper does not parse or expand translation text, resolve i18next options,
load resources, or establish runtime behavior. Results carry only
`evidenceLevel: 'static_tool'`.
