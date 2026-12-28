# Offline adversarial workflow smoke

The [version 1 example](../examples/workflow-adversarial-v1.json) is a synthetic
trigger → primary → challenger → arbiter → finish graph. Both turns use fresh
context. The graph schema and replay classifier, and the offline finding arbitration
rules, already existed. This example and its internal smoke runner connect those
parts for the requested sequence; they do not install a preset. The example model,
agent and version identifiers and limits are illustrative and resolve no registry.

The caller supplies the parsed document, a pin, a synthetic head and change, and
injected asynchronous handlers. The pin digest is SHA-256 over UTF-8 bytes of
JSON.stringify of the supplied parsed document; it is a local convention, not a
canonical JSON standard or authentication. The runner checks the pin and schema,
requires the exact five-node shape and fresh turns, and uses graph replay before
each node and after completion or failure. It retains an ordered terminal trace.
Each model handler receives only its own copy of the fixture. The runner checks
that the agents are distinct and compares the independently returned finding IDs.
If the primary reports no finding, the challenger must return a null ID and agree.
The arbiter receives both assessments separately. Missing, inconsistent or failed
work stops the graph. Incomplete results retain only successful assessments.
The arbiter may supply verifier evidence to the existing offline
arbitration contract; an unverified dispute remains human review. A clean fixture
has a separate no_finding outcome. Reaching finish, agreement, and even an
arbitration veto confer no publication or merge authority.

The focused tests run the example against synthetic clean and changed inputs and
assert the actual trace, distinct assessments, dissent, missing work, failure,
unresolved evidence and concurrent isolation. These are small smoke fixtures, not
the product corpus. The caller asserts the provenance of all inputs; this runner
does not authenticate identities, enforce model budgets, fetch evidence, or provide
durable execution. Injected handlers are trusted local test code. It does not
register agents, call providers, publish, implement admission or required-work
policy, or change the general interpreter. The original Product Spec v1.2 remains
unavailable, so exact §14 parity is unverified. Engineering must run the real corpus
and integrate trusted execution and policy before operational use; the owner must
make any outstanding preset suitability and release decisions.
