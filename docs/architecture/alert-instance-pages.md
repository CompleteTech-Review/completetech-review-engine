# Offline code-scanning instance pages

`createAlertInstanceSource` adapts an independently supplied alert inventory and
rule-to-tool mapping to the structural `AlertSource` contract used by evidence.
Its injected exchange receives a synthetic grant limited to the admitted
installation and repository with `security: read`, plus one alert number,
continuation and optional abort signal. It performs no token minting or network
transport. Callers can wrap it with the evidence authorization boundary to check
the current optional Security permission before and after every exchange.

An inventory item supplies the alert number and rule ID; the mapping supplies the
trusted tool ID. Each returned observation uses the instance's own commit SHA,
rule and location. Missing or malformed commits and locations fail the read; the
requested head and alert recency are never used to fill missing instance data.
Evidence can therefore discard stale instances while retaining exact-head
instances.

Continuation values carry installation, repository, requested head, inventory
position, alert number and upstream cursor. The adapter rejects values bound to
another scope or alert, carries continuations across empty intermediate pages,
and leaves repeated upstream continuation visible so the evidence reader reports
incomplete enumeration. A source read traverses at most 100 upstream pages and
returns a continuation when more inventory remains. Evidence applies its own
ten-page bound, so a complete empty inventory remains distinct from a traversal
that did not finish.

Fixtures model the API's instance page as `{ instances, next }`, with each
instance containing `commitSha`, `ruleId`, `location.path`, `location.startLine`,
`location.endLine`, `message` and normalized severity. Inventory and tool mapping
are independent caller inputs. These fixture assumptions and synthetic grants do
not establish live GitHub response behavior, authoritative enumeration,
installation permission approval or persistence. No manifest or permission
configuration is changed.
