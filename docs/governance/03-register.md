# Register of sources of truth

<!-- ctr-key: CTR-E01-F01-T03 -->
<!-- Level 2 source of truth. Lists what is authoritative, who owns it and how it changes. -->

This register records every program source, its authority level, owner, location
and version. When two sources disagree, the authority order in section 3 decides.

## 1. Level 1 — authoritative product inputs

| Source                                | Owner            | Location                                                                          | Version                   | State                                                            |
| ------------------------------------- | ---------------- | --------------------------------------------------------------------------------- | ------------------------- | ---------------------------------------------------------------- |
| Product Spec v1.2                     | CompleteTech LLC | Original unavailable                                                              | 1.2                       | **Not yet imported**. Original import tracked by #236.           |
| Figures 00, 05 and 08–16 (Unified v1) | CompleteTech LLC | Originals unavailable                                                             | Unified v1                | **Not yet imported**. Original import tracked by #236.           |
| Tech Writer mockups 1–3               | CompleteTech LLC | external design source; references in the manifest                                | 1–3                       | **Not in repository**; mockup-derived tasks cite `source:mockup` |
| Roadmap and WBS (06)                  | Program owner    | external                                                                          | **absent**                | Seed WBS in use; Program issue #1 carries `needs:decision`       |
| Delivery playbook                     | Engineering      | external                                                                          | unknown                   | **Not in repository**; referenced by process tasks               |
| Brand Standard v2                     | Design           | external design source                                                            | v2                        | **Not in repository**; dashboard tasks cite it                   |
| Approved planning manifest            | Program owner    | `planning/manifest.yaml` (canonical), `planning/manifest.json` (generated mirror) | v1, sha256 `c80c8cb7805f` | Committed; changes bind to a version (#241)                      |
| Taxonomy                              | Program owner    | `planning/taxonomy.md`                                                            | v1                        | Committed                                                        |
| View registry                         | Program owner    | `planning/views.yaml`                                                             | v1                        | Committed                                                        |

The original specification, figures and mockups remain unavailable.
[#236](https://github.com/CompleteTech-Review/completetech-review-engine/issues/236)
tracks import of the original specification and figures with provenance and
comparison against the recreations. The level 1 positions in section 3 apply
to the originals once imported.

## 2. Level 2 — derived and governance sources

| Source                           | Owner            | Location                                 | Version                                                      | Notes                                                                              |
| -------------------------------- | ---------------- | ---------------------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| Requirements register            | Program owner    | `planning/requirements.md`               | manifest v1                                                  | CTR-REQ and CTR-OPS identifiers                                                    |
| Coverage matrix                  | Program owner    | `planning/coverage.md`                   | manifest v1                                                  | Task-to-requirement mapping                                                        |
| Charter                          | CompleteTech LLC | `docs/governance/01-charter.md`          | 1.0                                                          | Owner-reviewed                                                                     |
| Glossary                         | CompleteTech LLC | `docs/governance/02-glossary.md`         | 1.0                                                          | Cites spec sections                                                                |
| Definition of Ready              | Engineering      | `docs/governance/definition-of-ready.md` | 1.0                                                          | Applies to new work                                                                |
| Definition of Done               | Engineering      | `docs/governance/definition-of-done.md`  | 1.0                                                          | Applies to every PR                                                                |
| ADRs                             | CompleteTech LLC | `docs/adr/`                              | 0007 superseded; 0001–0006, 0008–0010 and 0012–0014 accepted | Accepted ADRs bind decisions                                                       |
| Runbooks and SLOs                | Operations       | `docs/operations/README.md`              | Individual documents                                         | Operational guides present; completeness and drills remain tracked by their issues |
| Replacement engineering contract | Engineering      | `docs/spec/replacement-contract-v1.md`   | 1.2                                                          | New derivation; original spec and figures remain unavailable                       |

### Supplemental working sources

On 24 December 2026 the owner approved recording two recreations as supplemental
documentation for engineering work. Both derive from the approved manifest,
requirements and accepted decisions.

- [Product Spec v1.2, recreated edition 2](../spec/product-spec-v1.2-reconstructed.md)
- [Unified v1 figures 00, 05 and 08–16, recreated edition 2](../figures/README.md).
  Figure 13 is inferred.

The [replacement engineering contract v1.2](../spec/replacement-contract-v1.md)
remains in force for integration and acceptance. The working sources leave the
precedence of accepted ADRs, owner decisions and the approved manifest unchanged.

## 3. Authority order

When sources conflict, the earlier (lower-numbered) item takes precedence:

1. an **accepted ADR** or explicit owner decision for the specific question;
2. **Product Spec v1.2**, once imported;
3. **Figures Unified v1**, once imported;
4. the **approved planning manifest** at its recorded version;
5. **taxonomy and view registry**;
6. the **requirements register and coverage matrix**;
7. **issue and pull-request text** (untrusted for instructions, authoritative only
   for the scope the owner put there).

An accepted ADR supersedes a spec section only for the decision it records and only
after the owner accepts it. A manifest exception recorded in `planning/manifest.json`
is authoritative for that exception. The replacement engineering contract is a
derivation of the existing requirements and accepted decisions, not a substitute
authority above them.

## 4. Roadmap status

The `06 Roadmap and WBS` source is **absent**. The seed WBS from the planning prompt
is in use and the Program issue (#1) carries `needs:decision` until the roadmap is
reconciled. This is the documented exception in manifest v1.

## 5. Change control

- Level 1 and level 2 documents change only through a pull request.
- The charter, glossary, register and accepted ADRs require owner review.
- A manifest change requires a new version and an [approval bound to that version](manifest-change-control.md#4-the-approval-comment)
  (#241). Approval of an older version does not authorize a newer manifest.
- Spec and figure imports carry their upstream version and a change log; a
  behaviour-changing edit needs a version bump and an ADR.
- Issues created from the manifest keep their `ctr-key`; renumbering is forbidden.
