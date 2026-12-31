# ICU exact selector offset shadowing

`analyzeIcuExactOffsetShadowing` checks bounded, already parsed source and target
observations for caller-declared integer sample counts. It highlights a target
branch that receives a sample but omits an argument present in the corresponding
source branch. The diagnostic is branch-local, so matching aggregate placeholder
sets do not hide the missing argument.

Each parsed plural or ordinal plural supplies its offset and selector branches.
For a sample count, the analyzer checks the explicit integer selector `=n` first,
using the original sample count. If there is no exact match, it subtracts the
non-negative integer offset and looks up a caller-supplied category observation
for that message, full nested argument path, side, and adjusted count. A category
not present in the branch list falls back to `other` when supplied. The analyzer
does not derive categories or implement CLDR rules.

Category observations are caller data and must identify `source` or `target`,
message ID, full path, adjusted integer count, and category. Missing category
data emits `category-unavailable` and makes the result inconclusive. Repeated
argument names are distinguished by their enclosing argument and branch path.
Message IDs and source locations are retained on diagnostics.

Inputs are dense plain data with bounded message, node, depth, sample, string,
category, and diagnostic counts. The helper does not parse or execute translated
strings, infer sample distributions, or establish that observations came from a
particular parser or runtime. Results carry `static_tool` evidence only.
