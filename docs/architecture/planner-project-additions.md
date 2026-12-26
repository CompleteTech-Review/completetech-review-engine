# Offline Project additions

`planProjectAdditions` compares the eight named approved fields and six default
view names with a caller-supplied complete snapshot of one Project. The caller
supplies each field's expected type and options; the function does not choose a
customer's schema. Names and IDs are exact, case-sensitive strings. Inputs must
have no duplicate names in a namespace or duplicate observed IDs anywhere in the
snapshot, including unrelated objects. Lists, names and IDs are bounded. The
caller asserts Project identity, approval, freshness and completeness; the
function cannot verify those assertions.

Missing fields are proposed with their expected options. Existing fields of the
same type retain their IDs and only missing options are proposed. Existing fields
of a different type are reported as conflicts without any modification. Existing
views, including all their settings, are left untouched; only missing names are
proposed. Results are deterministic on repeated observations. After operations,
the caller needs a fresh complete observation to obtain newly assigned IDs.

The proposed Release must equal the milestone name exactly, and a selectable
Release must include that value among its expected options. This validates a
proposal, not a live item value. Specialists can be represented as text or, for
selection fields, using only observed option IDs. Missing IDs, conflicting or
missing fields, and multiple specialists in a single-select field remain
unresolved. Text uses a JSON array of names so that names remain unambiguous. No field values are written by this plan.

The module is not yet exported from the package entry point. This is a proposed operation list only. It does not authorize, query GraphQL,
check remote capabilities, create anything, or read back results. The write saga
must revalidate authorization and the inventory, handle races and platform
capabilities, perform writes and read back before reporting success.
