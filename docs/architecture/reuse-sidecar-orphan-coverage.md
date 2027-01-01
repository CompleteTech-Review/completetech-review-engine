# Offline REUSE sidecar orphan coverage check

`evaluateReuseSidecarOrphanCoverage` compares caller supplied before and after
file inventories, effective license and copyright presence, and normalized
REUSE license sidecar associations. The caller supplies trusted `{ from, to }`
rename pairs. The helper performs no checkout scan, sidecar discovery, tool
execution, license selection, or legal interpretation.

## Input contract

Each snapshot contains a `complete` flag, exact normalized repository relative
POSIX `files` with `{ path, observed, hasLicense, hasCopyright }`, and
`sidecars` with `{ path, targetPath }`. `hasLicense` and `hasCopyright` are
effective metadata flags: callers account for embedded file metadata and
applicable directory declarations before passing them. A sidecar association
must use the exact `<targetPath>.license` name. Paths are case sensitive,
trimmed, nonempty, relative, and may not contain backslashes, control
characters, empty segments, `.` or `..` segments. File and sidecar paths must
be unique. Each rename must refer to a before file and after file; rename
sources and destinations are each one to one.

Newly uncovered metadata is reported only for a trusted rename when both
inventories are complete and the effective before flag was present while the
after flag is absent. An orphan diagnostic accompanies a newly uncovered
license at the rename destination only when the original sidecar association
still exists after the rename and the old target name is absent from the after
inventory. Reusing the old name, moving the sidecar with the target, or
effective directory or embedded license metadata at the destination prevents
an orphan report. Unrelated file deletions do not produce orphan findings.

The output retains caller supplied provenance and maps `executed` to the
`static_tool` evidence level; other origins map to `model_inferred`. This is an
evidence ceiling and does not authenticate execution. Results are deterministic
and diagnostics are capped at 200 with exact `totalDiagnostics` reporting.

## Limits

This component assumes the caller has already established inventory authority,
rename trust, sidecar associations, and effective metadata. It does not parse
REUSE declarations or embedded metadata, verify provenance, scan a repository,
select a license, or make legal claims. Ambiguous rename or duplicate sidecar
associations are rejected as invalid input. Incomplete snapshots yield no
newly uncovered or orphan diagnostics.
