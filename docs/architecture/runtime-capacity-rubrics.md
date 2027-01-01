# Runtime capacity rubric contracts

`runtimeCapacityContracts` in `@ctr/model-registry` binds PerfLens,
ScaleArchitect and PlatformScout to their existing `@ctr/review` response schemas
and versioned rubric references. Each contract exposes the additional declarative
wire fields and validates the entire findings array through its existing strict
response schema after wire parsing. PlatformScout's environment is optional.

Each suffix is derived from the existing prompt builder only after verifying that
the rendered prompt starts with the exact supplied shared context string. This
preserves the shared prefix, including Unicode content, and returns only the
agent-specific suffix. The additional wire shape is suitable for provider schema
compilation; strict domain validation rejects unsupported types, verdict fields,
evidence above `model_inferred`, and arrays larger than the response schema's
100 finding limit. Capacity bottlenecks and capacity concerns remain distinct
ScaleArchitect types.

The focused tests compile each shape through `checkProviderRequest`, cover valid
round trips and the rejection boundaries above, and do not activate providers or
change shared stage registration or policy.
