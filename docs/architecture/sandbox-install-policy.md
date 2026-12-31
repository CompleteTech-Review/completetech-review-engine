# Sandbox package preparation policy

`resolvePackagePreparation` converts a platform profile and a requested package manager operation into a narrow request for the sandbox backend. Callers provide no executable name, arguments, environment, or filesystem path. The operation table owns the argument vector. Profiles are injected from a trusted platform catalog and enumerate the manager operations they permit; an unknown profile or an operation absent from the profile is refused before backend dispatch.

| Manager | Metadata preparation                    | Artifact preparation           | Script and build boundary                                                                                          |
| ------- | --------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| npm     | `view --json`                           | `pack --ignore-scripts`        | Pack lifecycle scripts are explicitly ignored. General install is unsupported.                                     |
| pip     | `index versions`                        | `download --only-binary=:all:` | Artifact preparation accepts wheels only, so source distributions and their build backends are excluded.           |
| Cargo   | `metadata --no-deps --format-version 1` | `fetch --locked`               | Metadata omits dependency resolution; fetch downloads locked artifacts without compiling or running build scripts. |
| Go      | `list -m -json`                         | `mod download`                 | Module metadata and downloads do not build or execute module code.                                                 |

The boundary reuses `selectToolConfigSource`: same-repository requests can select a trusted repository reference, while fork requests select only the platform reference. Missing or malformed identity and missing selected configuration fail closed. The selected source and opaque reference are carried on the backend request so resolution stays in the selected namespace.

The request records script and source-build restrictions, but those fields do not prove backend enforcement. The exact command shape, package manager version, trusted profile contents, configuration resolver, proxy behavior, and sandbox runtime must be controlled by the production platform backend. Any manager mode whose script-free behavior cannot be established must remain absent from the trusted profile. In particular, this policy does not treat a generic `--ignore-scripts` switch as a universal guarantee.

Request-level tests use a recording backend and inert JSON descriptions of npm lifecycle hooks, a pip source build backend, Cargo `build.rs`, and Go generation directives. They prove that refusals do not dispatch and that allowed requests contain the selected restrictions and platform-owned arguments. They do not launch package managers, observe real hooks, validate registry contents, or establish microVM/gVisor isolation. Those claims require backend integration and host qualification. No host fallback is provided.
