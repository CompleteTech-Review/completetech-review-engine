# Review state summary in the tenant dashboard

Each expanded repository panel derives a summary from the review response currently
displayed in that panel. `admitted` and `queued` count as queued; `running`,
`verifying` and `awaiting_developer` count as active; `completed` and `blocked` keep
their execution meanings. Every other state is counted as unknown and cannot inflate
the completed count. A decision such as `blocking` remains displayed separately from
execution status, so a completed review with a blocking decision remains completed
and retains its decision label.

The summary is labeled as the displayed list. It does not claim organization-wide
coverage or count distinct pull requests. It updates from each successful poll,
announces changes through a polite atomic live region, and is removed when the panel
collapses or its response becomes unavailable. Existing session and repository
authorization requests are unchanged.
