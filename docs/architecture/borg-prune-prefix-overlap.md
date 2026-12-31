# Borg prune prefix overlap review

`reviewBorgPrunePrefixOverlap` compares normalized Borg prune jobs across `base` and
`head`. It checks actual archive names from each complete inventory using explicit
literal prefix matching, then compares archive identities scoped by opaque repository
ID. Prefixes that could overlap as strings do not count unless an inventoried archive
name actually matches.

Each archive supplies its repository ID, normalized name, known owner job IDs, and an
ownership completeness flag. Each job supplies its stable job ID, repository ID, prefix,
and selector kind. Ownership is foreign when at least one owner differs from the pruning
job; an archive shared with the pruning job is intentional and is not foreign.

An assessment reports only job IDs, opaque repository ID, and bounded counts. Archive
names, archive contents, and repository URLs are not returned. A new overlap means an
archive selected by the head job was not selected by that same job in base and has a
different owner in the same repository. Prior foreign matches still selected in head
are reported as stable overlap. This distinguishes a newly broadened selection from a
pre-existing overlap.

Unknown ownership, unsupported patterns or unknown prefixes, and an incomplete inventory
on either side make the assessment inconclusive. Inputs are bounded to 10,000 archives,
jobs, and owner IDs per collection; output archive counts cap at 10,000. Invalid,
duplicate, or unnormalized records are rejected.

Every report and assessment carries `model_inferred` attribution. This offline check
does not execute Borg, infer actual deletion, inspect archive contents, contact storage,
or demonstrate backup or restore success. Callers must provide complete and accurate
inventories and owner mappings.
