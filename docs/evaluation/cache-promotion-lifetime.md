# Offline cache promotion lifetime review

`reviewCachePromotionLifetime` compares the freshness deadline of an entry in a source tier with its deadline after promotion to an explicitly related destination tier. Callers normalize configuration into bounded route records; this helper does not read cache contents or vendor configuration.

## Input and comparison

- Input contains at most `1000` route records. Each record has a bounded `routeId`, cache `key`, insertion and promotion offsets, source lifetime, destination policy, and one bounded source reference.
- Offsets and finite lifetimes use non-negative safe integers with explicit units (`ms`, `s`, `m`, or `h`). Conversion and all deadline arithmetic use `BigInt` milliseconds. Values whose normalized individual duration exceeds `Number.MAX_SAFE_INTEGER` are rejected.
- A destination policy is either `inherit-remaining-lifetime`, which retains the source absolute deadline (or has zero remaining lifetime when promoted after expiry), or `fresh-duration`, which starts the stated duration at the promotion offset.
- Routes are identified by both explicit `routeId` and key. Equal keys on unrelated routes remain separate. Results sort deterministically by route ID and key.
- A promotion after the source deadline is retained and reported as `promoted-after-source-expiry`; it is not discarded. Other routes report `freshness-extended` when the destination deadline exceeds the original source deadline, including exact excess milliseconds, and `freshness-preserved` otherwise (including equality).
- Any unknown insertion offset, promotion offset, source lifetime, or destination duration produces `timing-unavailable` without inferred deadlines.
- Unexpected keys, invalid identities (`^[A-Za-z0-9][A-Za-z0-9_.:-]*$`, max length `128`), invalid source coordinates, and oversized arrays throw `invalid normalized cache promotion lifetime input` without echoing raw values. An omitted or unknown time base is inconclusive; no vendor defaults are assumed.
- Every observation is labeled `model_inferred` and carries its source reference.

## Limits

This is an internal offline calculation. It does not inspect live caches, establish that tiers are actually related, infer vendor defaults, or prove that an entry was retained in a running system. Callers supply the normalized route relationship and timing evidence.
