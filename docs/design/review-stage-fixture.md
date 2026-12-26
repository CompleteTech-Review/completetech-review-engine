# Review stage preview fixture

`/dashboard-preview/review` is a static, fictional review. The current and reviewed
heads appear above the stage view, alongside the overall status, following the
pull request review wireframe. When the heads differ, all displayed results are
marked stale; matching heads are identified as current.

Each fixture stage has a stable ID, a name, dependency IDs and an optional status.
The ordered cards display every stage and spell out dependencies by name and ID,
including unknown IDs. A missing status is shown as “No result”; it is not inferred
from dependencies. This text is the dependency view and requires no pointer or
color interpretation. An empty stage list has an explicit empty state.

This preview makes no requests and grants no access. React Flow, real run data,
authorized sessions, navigation and live review integration are future work. The
fixture does not validate arbitrary workflow definitions or determine execution order.
