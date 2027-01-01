# Incremental attribution overflow

The focused regression test generates an inventory of rename pairs with exact
agent scopes. At the boundary, 20 renames contribute 40 current and previous
names to each of 250 selected agents, producing exactly 10,000 attribution
matches. The explanation agrees with the planner, includes both sides of each
rename, and preserves the open finding verification at the new head.

The over-budget case adds one selected agent, for 10,040 matches. The unrelated
agent remains unselected, and a closed finding remains absent from verification.
`explainIncrementalReview` throws at the attribution limit instead of returning
a partial explanation. Independently, `planIncrementalReview` still selects all
251 relevant agents, and the pinned `runIncrementalWorkflowSmoke` graph invokes
each once and verifies the open finding at the new SHA. The test uses generated
local inputs and the existing pinned workflow example; it makes no routing,
publication, or durable state changes.

The fixture stays within planner limits: 20 changes, 252 total agents including
the unrelated control, 10,040 total scope paths, and two findings. This is
offline evidence for these synthetic inputs. It does not establish that a real
caller supplies a complete or authorized diff, scopes, or finding inventory;
does not exercise durable scheduling or concurrent head changes; and does not
prove production handler behavior or publication safety. Production integration
must continue to authenticate and bind inputs, execute every planned task, and
revalidate the head and policy before publication.
