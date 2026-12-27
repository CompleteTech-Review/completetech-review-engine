# Finding detail preview

`/dashboard-preview/review` links each finding to `/dashboard-preview/finding?id=<fixture-id>`. The route accepts one exact, case-sensitive ID from `reviewOutcomesFixture`; missing, repeated and unknown IDs show an unavailable state. It never substitutes a different finding. Detail records are separately keyed to fixture IDs, so a matching finding without details shows evidence as unavailable.

The first fictional finding illustrates file and line, evidence level, reproducibility, reviewer assessments, history, tool output, a patch and an example GitHub comment URL. Tool output and patches render as text. The second illustrates missing evidence. The comment URL is an illustrative external link, not a verified live comment. All data is synthetic; the preview uses no session, API, live review or mutation. Real finding details and authorized GitHub integration remain future work.
