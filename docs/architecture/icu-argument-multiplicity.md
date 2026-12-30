# ICU argument multiplicity

`compareIcuArgumentMultiplicity` is an internal offline check over two decoded
`FormatJsMessageObservation` trees. It reports when the target uses an argument
name and kind a different number of times than the source, including a repeated
or dropped occurrence when the message wide set of argument names is unchanged.
Counts are grouped by argument kind and the matched enclosing `select` branch
path. Diagnostics retain the target source location and are static review
observations; they do not declare a translation incorrect or rewrite a message.

Input order does not affect results. Sibling branches remain separate, and
nested selects are paired by their select name and enclosing branch path. Plural
and `selectordinal` branch contents are not paired because locale specific
categories can differ without a direct correspondence. Their selectors and
subtrees are not used to make occurrence claims. If either parse is unavailable,
unsupported, or the message wide set of argument names and kinds differs, the
result is inconclusive.

The supported input is an already parsed FormatJS argument tree using the
`argument`, `number`, `date`, `time`, `plural`, `select`, and `selectordinal`
kinds, with bounded nesting, argument counts, branch counts, and string sizes
from `FORMATJS_PARITY_LIMITS`. The helper accepts no raw message text, performs
no parsing or formatting, and uses local data only.
