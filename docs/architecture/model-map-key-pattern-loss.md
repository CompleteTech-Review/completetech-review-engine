# Model map key pattern loss

`compareModelMapKeyPatternLoss` compares bounded caller supplied draft 2020-12
object schema fragments offline. It visits dictionaries at the root and under
properties that exist on both sides, using typed JSON property paths such as
`$.properties["labels.v1"]`. A property name is a dictionary key constraint;
ordinary value schemas are not inspected for compatibility.

The comparison reports only removal of `propertyNames.pattern` when the old
pattern is an anchored literal prefix and a witness key is demonstrably allowed
by the retained schema structure after the removal. The supported prefix syntax
is `^` followed by literal characters; regex metacharacters must be escaped.
Caller patterns are parsed as text and are never compiled or executed. The
diagnostic includes the original pattern and witness key so the model-inferred
evidence can be reviewed. Results are sorted by traversal path and deterministic
under property insertion order.

Arbitrary regular expressions, unchanged or relocated constraints, extra
`propertyNames` restrictions, `patternProperties`, closed maps, and
`unevaluatedProperties: false` are conservative no-report cases. Empty-only
maps are not reported because the removed name constraint cannot admit a key.
Unsupported or malformed schema fragments produce one `inconclusive` result.
Input size, depth, collection count, strings, and output are bounded. No model,
regex engine, external tool, or runtime service is called.

The evidence level is always `model_inferred`. This structural comparison does
not establish runtime validation behavior, execute schemas, or make a policy
decision. Integration with review workflows remains open.
