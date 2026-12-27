# Local staged secret scan

This optional pre-commit hook scans added and changed staged blobs using Git and
Python 3's standard library. From the repository root, opt in with:

```sh
git config --local core.hooksPath .githooks
```

This replaces any existing `core.hooksPath` for this repository; integrate the
hook into existing hooks if needed. To remove this setting, run
`git config --local --unset core.hooksPath`. Installation is never automatic.
Run the check directly with `python3 scripts/scan_staged_secrets.py`.

The scanner reads the index rather than the working tree, including renamed
files, and ignores deletions. It scans regular files and symbolic link blobs;
unmerged entries, unsupported entries such as submodules, and Git read errors
stop the commit with a generic error. Findings report escaped paths and rule
identifiers, never matched content. Review filenames before sharing output, as
filenames themselves may contain sensitive information. Remove a secret from
the staged content and stage the corrected file; an unstaged correction alone
does not change what will be committed. Rotate exposed credentials using the
appropriate procedure, including the [GitHub App rotation runbook](../operations/github-app-rotation.md).

The `private-key` rule detects common PEM private-key headers. The
`credential-assignment` rule detects nonempty literal assignments to the secret
settings listed in `packages/config/src/index.ts`, including database URLs and
AWS credentials. Empty values and Secrets Manager ARN references are allowed.
The scanner allows `$NAME` and `${NAME}` unquoted or in double quotes. Single
quotes make these values literal in the shell, so the scanner flags them.
This rule applies across file types even when a loader such as Node's native
`.env` loader leaves all variable references unexpanded. The scanner treats
other nonempty values as literals, including synthetic local defaults. Use empty
values or references in staged examples. Assignment matching is line based,
anchored at the start of a line, and supports common env, JSON and YAML forms.
It does not parse every language or detect all credentials, encoded values,
or secrets under other names. It scans changed blobs only, not repository
history. False positives and false negatives are possible. Review staged
changes and use additional controls.
Local hooks can be bypassed and this opt-in check is not repository enforcement.
