# Translation namespace key shape

`inspectTranslationNamespaceKeyShape` scans caller normalized locale resource trees for
distinct string leaf declarations that expand to the same lookup path. The caller must
provide the effective `keySeparator` (`false` or a nonempty string) and the effective
namespace list. Missing or mismatched settings produce uncertainty records; the helper
does not infer defaults. Resources are compared only within the same locale and
namespace.

Each object property contributes its raw name to the reported location. With a string
separator, the property name is split into lookup path segments; with `false`, it stays
one segment. Nested properties contribute their segments independently. Thus nested
`{ menu: { title: ... } }` and literal `"menu.title"` collide only when the effective
separator is `"."`. The scanner reports duplicate lookup paths and a string leaf that
is a prefix of another declaration's path. Empty objects do not declare string leaves.
Locations and lookup paths are property names only; translated values are never
returned.

Inputs must be decoded plain object trees containing strings and objects, without
arrays, accessors, symbols, cycles or shared references. Traversal is bounded by 20,000
nodes, 32 levels, one million tree characters, and 1,024 characters per property.
Resources and namespaces are bounded as stated in the exported limits. Invalid input
or limit exhaustion throws rather than yielding partial results.

This is a structural check over an already normalized catalog. It does not invoke
i18next, resolve namespace aliases or fallback, model plural/context variants, or pick
resolution precedence. The caller is responsible for establishing that supplied
settings are the effective settings for each resource and that the normalized input is
complete. The result is internal static evidence, not proof of runtime behavior.
