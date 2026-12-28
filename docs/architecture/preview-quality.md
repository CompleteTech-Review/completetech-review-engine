# Quality preview

`/dashboard-preview/quality` is a read-only, standalone dashboard preview. It uses invented local counts and report sections, without sessions, API calls, live actions or customer data. The report links lead to fictional summaries on the same page, not stored evaluation receipts.

Each series is identified by preset, model and model revision. Observations within a series are ordered by date and retain their own denominators: precision is true positive findings over assessed findings, acceptance is accepted findings over findings with an acceptance decision, comments per pull request is comments over pull requests, and false-block rate is blocked clean cases over clean cases. These invented denominators are examples, not a production metric contract. Zero denominators are unavailable rather than zero; no global average is computed from percentages.

The existing mock evaluation runtime can produce single-run synthetic metrics, but it does not provide this preview's multi-model or per-agent series. The issue's trends and report links are therefore demonstrated with fixtures only. An authorized dashboard API, trusted identities and provenance, real reports, and live evaluation remain future work for their owners. No quality gate or threshold is established here.
