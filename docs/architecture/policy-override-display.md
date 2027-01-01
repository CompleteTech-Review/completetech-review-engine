# Repository policy comparison in the dashboard preview

The read-only example at `/dashboard-preview` covers the offline parts of
CTR-E17-F08-T02, CTR-E18-F03-T01 and CTR-E18-F03-T02. The file, server override
and inherited layers all have fictional revisions. The table caption identifies
the two revisions being compared.

## Reading the comparison

The preview uses the [repository policy contract](repository-policy.md) for
mandatory agents and all eight supported thresholds.

- `resolvePolicy` supplies inherited limits from defaults, platform and organization
  layers. `resolveRepositoryPolicy` supplies the parsed file and the effective base
  policy with its per-field source. An omitted value reads “Not set”. Zero, false,
  an empty provider list and an unrestricted provider list have distinct meanings.
- `resolveRepositoryPolicyOverride` supplies the effective values and conflicts.
  A conflict retains the base source, which can be inherited. An accepted threshold
  shows Server as its source even if it matches the base. Only agents added to the
  mandatory set give the server credit for an addition.
- In the example the server lowers the budget from 12 to 10 review units. Its
  proposal to lower minimum confidence to 0.75 loses to the file's 0.8. The
  organization still requires verification even though the file omits it.
  If validation fails, the comparison shows a fixed unavailable message and
  omits all rows and error details.

The second table illustrates models, preset and risk level. The override resolver
does not decide those settings. The two file change examples still use
`previewRepositoryPolicyChange` independently of the override. One replaces
reliability with performance. The other tries to remove mandatory security and
is blocked.

## Offline limits and rollback

The example reads no repository data and offers no edit or apply action.
Its revisions prove no origin or freshness. A live integration needs an
authorized repository read, trusted base-branch and override revisions,
revalidation against concurrent changes and atomic audited writes. The design
owner still needs to approve the live view. The policy owner must decide how
live conflicts are displayed and audited and how mandatory policy is enforced
before edits. No live enforcement or approval is established here.

The focused web tests cover resolver agreement, invalid input, table headings
and both change examples. The dashboard axe checks run in jsdom. Layout,
contrast and keyboard use still need browser review. Revert the preview change
to restore the prior example table. No stored data or policy rules change.
