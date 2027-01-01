# Protobuf HTTP path binding fit

`packages/evidence/src/protobuf-http-path-binding-fit.ts` is an internal, offline helper that checks whether retained protobuf HTTP path variables still resolve to supported singular scalar request fields after a descriptor change.

## Scope and boundaries

- Inputs are caller-normalized service, method, request type, message field, and explicit already-parsed `fieldPath` variable observations. No files, compilers, or external tools are executed.
- The helper follows existing RPC field impact conventions: it calls `diffProtobufRpcs` for canonical service and method identity validation, checks only retained services and methods whose `requestType` is unchanged, and fans shared request messages out to every matching service/method binding.
- Primary (`primaryHttpBinding`) and additional (`additionalHttpBindings`) bindings are distinguished via `bindingRole`. Custom verb templates (for example `/v1/{resource.id}:archive`) work because path variable paths are provided already parsed.
- Traversal follows singular `message` fields and requires the terminal field to remain a singular supported scalar (`double`, `float`, `int32`, `int64`, `uint32`, `uint64`, `sint32`, `sint64`, `fixed32`, `fixed64`, `sfixed32`, `sfixed64`, `bool`, `string`). `bytes`, `enum`, `map`, `message`, and `repeated` fields are rejected as terminal targets.
- Path traversal is bounded by `MAX_PATH_DEPTH` (16; optionally lowered via `maxDepth`), safely terminating on cyclic descriptor graphs and emitting `path-depth-exceeded` with `cycleDetected` when a cycle repeats within the exceeded bound.
- Source references (`variableSource`, `beforeSource`, `afterSource`, `source`) are validated and preserved on diagnostics.
- All diagnostics carry `evidenceLevel: 'static_tool'`. HTTP body mapping and protobuf wire compatibility decisions are intentionally kept separate.
- This module is internal and is not re-exported from `@ctr/evidence`.

## Verification

Run the focused unit test suite from the repository root:

```sh
pnpm --filter @ctr/evidence exec vitest run test/protobuf-http-path-binding-fit.test.ts --maxWorkers=1 --disableConsoleIntercept
```

## Limitations

- This helper validates normalized offline descriptors only; it does not extract `google.api.http` options from `.proto` files or run `protoc`/`buf`.
- It does not assert HTTP body mapping compatibility, wire compatibility, or runtime transcoding behavior.
