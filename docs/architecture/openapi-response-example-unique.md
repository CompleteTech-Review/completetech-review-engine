# OpenAPI response example uniqueness evidence

`compareOpenApiResponseExampleUnique` compares caller-decoded OpenAPI 3.0 and 3.1 documents offline. It reports an explicitly named inline JSON response example when the operation, status, media type, example name, and example value remain the same, while an array property changes from `uniqueItems` disabled to enabled and its example contains duplicates.

Equality follows JSON structure: object member order is ignored, array order is significant, and strings, numbers, booleans, and null remain distinct. The diagnostic gives only the first duplicate index pair for each affected example property and does not include sample values. Empty arrays and violations already present before the schema change do not produce findings. This check is separate from default value checks and schema widening.

Malformed or unsupported OpenAPI shapes, non-JSON graphs, cycles, and inputs over the traversal limits return one `inconclusive` result without partial findings. External examples and `$ref` examples are unavailable and are not resolved. Static analysis of caller-provided documents does not establish that examples are exercised, that the documents came from a verified repository revision, or that runtime responses satisfy the contract. Downstream evidence must preserve the `static_tool` limitation and provenance requirements.
