# Fusion cancellation and immediate replay

`runFusionTurnProjection` owns one validated fusion request and binds its
response to the requested head SHA and the members captured from that request.
The cancellation replay suite uses deferred promises to control settlement
order: the first turn captures its request, its signal is aborted, a replacement
turn runs against a different head, and the first valid response arrives last.
The cancelled projection rejects after that response and produces no member
records; the replacement keeps its own rubric text, member ownership, and head
binding.

The fixtures use the checked-in eligible `clean-code` and `test-pilot` manifests,
low risk, no mandatory members, and synthetic rubric text and findings. These
assumptions exercise the offline fusion boundary without invoking providers,
changing routing, or making a new mandatory-agent policy decision. A separate
case starts two projections at once with the same agent keys but distinct rubric
text and head SHAs, and another verifies that a missing result section on the
replacement remains `missing`.

The suite calls `runFusionTurnProjection` directly for each attempt. It verifies
detachment and projection behavior, not a production retry scheduler, provider
request cancellation, durable workflow replay, or persistence of member
records. Those integration behaviors still require validation in their owning
runtime and provider environments.
