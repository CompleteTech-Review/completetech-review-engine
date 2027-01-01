# i18next nesting count binding loss

`compareI18nextCountBindingLoss` compares caller-parsed source and translated
i18next nesting calls after the caller has resolved their resource targets and
plural-family identities. Each call carries its parent key, target key, an
explicit family identity, and a normalized count observation. Locale is part
of each validated key, while matching uses parent and target namespace and
path plus the family identity. This keeps bindings attached to their target
when calls are reordered or when different targets use different variables.

Counts are represented distinctly as finite numeric literals, forwarded
variable identities, confirmed absence, dynamic expressions, or unknown
inherited options. Literal zero is an ordinary literal. Matching known
observations report `unchanged`, `count-lost` when a supplied count becomes
confirmed absent, or `count-changed` for another difference. Dynamic counts
and unknown inherited options remain inconclusive. An unmatched context is
inconclusive when either inventory is incomplete; absence of a call in a
complete inventory does not itself assert count loss.

Repeated calls are retained as separate observations and paired in stable
normalized count order within the parent, target, and family context. Exact
duplicate observations are valid. Results are sorted deterministically and
contain resource identities and count bindings only, never message text.

The caller supplies source and translated observations from its parser. This
helper does not parse translation syntax, evaluate expressions, infer i18next
defaults or inherited options, resolve plural families, or fetch CLDR data.
Inputs are bounded by `I18NEXT_COUNT_BINDING_LOSS_LIMITS`; invalid shapes and
non-finite literals are rejected. Results carry `evidenceLevel: 'static_tool'`
and do not establish runtime behavior or translation quality.
