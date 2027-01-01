# Fusion split quality replay

`compareFusionSplitQualityReplay` is an internal, offline adapter from synthetic
group responses through `splitFusionResults` into the paired fusion quality
scorer. Each case carries the trusted member roster and head SHA, dedicated
observations, and separate independently recorded input digests for dedicated
and fused execution. Cases retain successful members with zero findings.

The adapter bounds a replay to 100 cases, 32 members per case, and 500 findings
per case. A failed or missing fused member makes the comparison incomplete.
Finding identities must be unique within each case, and the core split
projection validates member ownership and head binding before scoring. Input
digests must match across the two observations; the caller supplies the
inclusive lost plus extra tolerance.

The replay is synthetic and advisory. It does not call paid models, enable
rollout controls, choose a threshold, or establish production quality or live
authorization. Trusted rosters, head SHAs, digests, and dedicated observations
remain caller-provided evidence.
