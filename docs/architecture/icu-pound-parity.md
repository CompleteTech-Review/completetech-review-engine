# ICU plural pound parity

`compareIcuPoundParity` compares active rendered `#` counts in bounded, already parsed
ICU message structures. The caller supplies source and target argument trees. It performs
no parsing, I/O, locale lookup, or translation generation.

Each branch carries `poundCount`, the number of active pound tokens directly in that
branch's text. Quoted literal pound signs therefore have a count of zero. Plural and
selectordinal branches establish a pound owner. A pound in a nested `select` branch
remains owned by the enclosing plural, while a nested plural establishes a new owner.
The parser or caller that builds the observations must preserve those active-token
counts and the nested argument structure.

The comparator only pairs plural branches whose surrounding structure, argument names,
and selectors match exactly. Locale-specific categories are retained: for example, a
source `few` branch is not paired with a target `other` branch. A `lost-pound` diagnostic
is emitted when the matching target branch has fewer active pounds than the source.
Extra target pounds are not reported. Missing branches and different or unsupported
structures remain inconclusive and do not produce a guessed parity result.

Traversal is bounded by `ICU_POUND_PARITY_LIMITS` (50,000 nodes, depth 16, 64 branches
per argument, and 1,000 arguments per list by default). Malformed inputs and exceeded
limits throw. The helper does not validate ICU syntax, plural offsets, argument parity,
CLDR category completeness, or rendered output from a runtime formatter.
