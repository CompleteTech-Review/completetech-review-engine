# ModelGuard conditional output field comparison

`compareModelOutputConditionalFields` is an internal, bounded, offline comparison for decoded inline object schemas. It recognizes one narrow conditional per object: an `if` clause whose `required` list contains only a declared discriminator and whose `properties` entry tests that discriminator with one primitive `const`. The optional `then` and `else` branches may contain only a `required` list of unique declared field names. An omitted branch has no conditional requirements.

At retained object paths, both revisions must use the same discriminator and a constant with the same primitive type and value. The comparator reports added or removed branch requirements in deterministic order. Paths are arrays of property name segments, and diagnostics include field names without copying the constant value. Fields required unconditionally by either revision are not reported as branch changes.

The traversal limits are 20,000 nodes, depth 12, width 1,000, and string length 512. Malformed lists, ambiguous or unsupported conditions, changed conditions, unsupported references or keywords, incomplete inputs, cycles, incompatible retained shapes, and limit violations produce one `inconclusive` diagnostic and suppress partial observations. `dependentRequired` remains a separate presence-triggered comparison in `model-required-dependencies.md`.

Results remain `model_inferred`. This helper does not execute schemas, make provider calls, establish runtime validation, or change the gateway validator. Array schemas, compound conditions, and branch schemas beyond required field lists are outside the supported subset.
