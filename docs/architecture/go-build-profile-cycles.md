# Offline Go build profile cycle comparison

`compareGoBuildProfileCycles` pairs caller supplied base and head observations
by target OS, architecture and a sorted, deduplicated set of build tags. Each
pair is passed independently to `compareGoImportCycles`, so edges observed in
different build profiles cannot form a synthetic cycle. Every result includes
its normalized profile identity. A profile seen on only one side is reported as
`missing-counterpart`; conflicting duplicate observations and failed or invalid
package listings remain inconclusive without hiding other valid profile pairs.

The adapter accepts at most 64 profiles per revision and at most 64 tags of up
to 128 characters per profile. The underlying adapter bounds package and import
records. Malformed profile collections are rejected with an `invalid-input`
diagnostic. It
does not invoke `go list`, inspect source files, infer build tags, merge package
inventories, or establish that an upstream tool ran. Results retain the
`static_tool` evidence ceiling and reflect only the caller supplied static
inventory. Missing observations and listing failures mean coverage is unknown;
they do not prove the package graph is acyclic. Runtime behavior, platform
selection and generated sources remain outside this evidence.
