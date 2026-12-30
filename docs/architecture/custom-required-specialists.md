# Custom smoke required specialists

The offline custom workflow smoke runner accepts an optional `requiredSpecialists`
list. Each entry pins an agent key and semantic manifest version. When supplied, the
list must be nonempty, contain valid keys and versions, and name each agent once.

After hashing and parsing the caller's document, the runner checks each pin against
explicit `specialist_agent` nodes in that digest-verified graph. A routing preset or
arbitrator node does not satisfy the requirement. A missing required node, a version
mismatch, or conflicting versions for a required identity rejects the run before any
handler is called. The check also runs when a completion ledger is supplied, before
resuming replay; a valid partial ledger still skips completed graph nodes.

The option is caller supplied and remains an offline smoke assertion. It does not
select tenant roles, resolve production policy, persist the required set, or activate
specialists. Callers that omit it retain the existing smoke behavior.
