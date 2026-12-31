# Fallback record identity capture

`decideRecordedFallbackSubstitution` captures tenant, run, stage, decision ID,
and the exact fallback list pin once inside its guarded input path. It validates
those captured values before calling either port and uses them for the list read,
receipt identity, and recorded pin. A throwing getter or invalid captured value
returns `incomplete` with `invalid_input` without touching the ports.

The regression suite uses changing getters and a recording in-memory port to
confirm that one captured identity and revision determine the operation. It
reproduces the resulting receipt against the original pinned list and checks the
selected model and ordered rejection reasons. This verifies the offline
composition contract; it does not establish production tenant authorization or
durable receipt storage.
