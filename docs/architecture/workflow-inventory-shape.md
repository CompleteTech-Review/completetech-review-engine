# Workflow model inventory shape

`POST /workflow-versions/validate` treats `availableModelTurns` as complete only
when it is an array of unique pins. Each pin must have exactly three own enumerable
fields named `provider`, `model` and `modelRevision`, each containing a nonempty
string. Key order is immaterial. Inherited, nonenumerable, missing and extra fields
make the whole tenant policy snapshot unavailable, as do duplicate full provider,
model and revision tuples. Multiple revisions of the same provider and model are
valid distinct pins.

An unavailable inventory produces the existing policy unavailable diagnostics and
no per-node model availability matches. A valid inventory matches nodes using the
full provider, model and revision tuple. This route remains an incomplete diagnostic
response; it does not activate workflows, change policy storage or resolve live
models. Graph validation remains independent of inventory shape.
