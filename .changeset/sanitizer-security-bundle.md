---
'@ctr/core': patch
---

Harden `sanitizePublishedText` across the publication sanitizer security bundle:

- Prevent internal `\uE000CTRQK…\uE001` / `\uE000CTRNAME…\uE001` placeholder leaks across
  nested single- and double-quoted credential assignments (#1241).
- Strip all Unicode `Default_Ignorable_Code_Point` ranges (including unassigned/reserved
  ranges `U+FFF0-U+FFF8` and `U+E0000-U+E0FFF`, literal and entity-encoded) before
  credential and token matching (#1224).
- Share one flat-span recognizer for `ghs_` prefix/body formatting splits and legacy token
  shapes (`gh[pour]_`, `github_pat_`, `AKIA`, `xox[baprs]-`) (#1218).
- Alias overlong (>500-char), entity-encoded, backslash-escaped, and inline-formatted
  credential keys plus encoded assignment delimiters without global quote-parity
  heuristics (#1117, #1186).
- Track parser-owned removed markup owners (HTML comments/tags, Markdown images, `\href`)
  for pending credential/Bearer continuations per accepted ADR 0011 and hidden `ghs_`
  token-body fragments (#1088).
- Replace the quadratic multi-delimiter bare-assignment lookahead with linear monotonic
  pointer scanning (#1108).
