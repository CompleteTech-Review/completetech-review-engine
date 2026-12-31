---
'@ctr/evaluation': patch
---

Ensure `inlineVolumeDistributionReport` shares the validated receipt and mapping
snapshot captured for `mappedInlineCommentsReport` so inherited custom iteration
cannot alter the distribution, maximum ties or mapped average independently.
