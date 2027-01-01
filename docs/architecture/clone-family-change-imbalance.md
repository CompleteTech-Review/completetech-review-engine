# Offline clone family change imbalance

`compareCloneFamilyChangeImbalance` consumes complete base and head inventories of normalized clone members. Each member needs a caller supplied stable `familyId` and `memberId`, its block location, and a normalized `sha256:` content digest. The IDs establish correspondence when a block moves; the digest describes normalized block content independent of its location. Changed lines are supplied separately for the head revision.

Only families with at least two surviving mapped members are compared. Their base digests must all agree. A member is changed when its before and after digests differ; an overlapping changed-line range must corroborate each changed head block. Families with both changed and unchanged survivors are `imbalanced`, while families where all or none changed are `balanced`. Results point to changed blocks and untouched sibling locations. Added and removed member IDs are reported alongside surviving-member analysis.

Incomplete base, head, or changed-line scans suppress all conclusions. A changed digest without a changed-line overlap is treated as ambiguous correspondence and likewise suppresses all conclusions. Duplicate identities or locations and malformed digests are rejected. Inputs are bounded to 10,000 members per snapshot, and evidence is capped at `static_tool`.

This helper does not discover clone families, authenticate IDs or digests, normalize source text, infer semantic equivalence, or execute a scanner. The caller must ensure normalized digests and complete inventories refer to the intended revisions. Textual change patterns do not establish semantic inconsistency, and the reported status only describes whether supplied content digests changed across surviving copies.
