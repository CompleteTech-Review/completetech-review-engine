# RaceWatch detector attribution index

`assessRaceWatchFindings` in `packages/evidence/src/racewatch-detector-pairs.ts`
previously guarded outer work with `MAX_COMPARISONS` (`findings * reports`) while
scanning `findings` linearly for every mapped reported pair. Under dense reports
with many unrelated fingerprints, inner matching work scaled with
`reports * reportedFindings * findings`.

During finding validation, the matcher now builds a unique `Map<string, string>`
that indexes each trusted `fingerprint` to its precomputed normalized two-site
access-pair key. For each reported pair, matching checks the index once and
skips unrelated or already-reproduced fingerprints before mapping detector
accesses. Caller order, the two-site order-independent comparison, existing
input limits, scope and attestation gates, evidence ranking, frozen outputs, and
card/summary wording remain unchanged.
