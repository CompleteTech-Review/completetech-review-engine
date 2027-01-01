# Offline release bin command retarget check

`compareReleaseBinCommandRetargets` compares caller-normalized package `bin`
commands and complete shipped-file inventories across `before` and `after`
revisions. Package identity is preserved, including scope. The caller converts
npm's scoped or unscoped shorthand `bin` form to its inferred command and
converts explicit command maps to the same normalized entries, retaining the
source file and line for each declaration.

A retarget is reported only when the same package retains the same command,
the normalized target changes, and both old and new target files occur in their
respective complete inventories. Missing head targets, commands provided by
multiple packages in the head snapshot, and newly introduced command aliases
that point at another command's target are reported separately. Paths accept a
single leading `./` and use the release entrypoint helper's safe relative path
rules; dot segments, absolute paths, backslashes, empty segments, and malformed
records are rejected. Inputs and output ordering are deterministic.

All findings carry `static_tool` evidence. The comparison is bounded to 500
packages, 200 commands per package, 10,000 files per package, and 512-character
relative paths. Incomplete snapshot or package inventories produce an
`inconclusive` result and suppress findings. Source locations are caller
provided static coordinates; this helper does not verify them.

This internal `@ctr/evidence` helper does not read manifests, infer shorthand
commands, execute package scripts, resolve global installations, unpack package
archives, or establish that supplied file inventories are authentic or complete.
It does not decide which executable wins when commands collide. Trusted
extraction, revision binding, and runtime integration remain caller or owner
responsibilities.
