# Mixed specialist checkbox rounds

`renderInterviewQuestionSelection(selection, firstQuestionNumber)` in
`@ctr/core/interview-rubrics` renders one to three explicitly selected questions
from registered specialist rubrics. Each item contains its exact manifest and a
zero-based question index. Selection order determines display order; repeated
specialist questions, missing or out of range indices, stale rubric references,
invalid manifests and numbering outside 1–999 reject the complete selection.

The renderer preserves each source specialist key, prompt, option labels and
reasons, the Not sure option and the Why it matters line. Question numbers are
assigned consecutively from the supplied first number. The existing
`renderInterviewRound` uses the same renderer and retains its original output.

This is an offline checkbox renderer. It does not choose questions, validate
whether a specialist is engaged, expose a route, register a round or post a
comment. A caller must make and authorize those decisions in its own session
flow.
