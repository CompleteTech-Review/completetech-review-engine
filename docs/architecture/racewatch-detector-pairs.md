# RaceWatch detector access pairs

`assessRaceWatchFindings` projects bounded, normalized Go race detector and
ThreadSanitizer observations over a head and repository scoped finding list. A
trusted finding fingerprint must be associated with both access sites, including
their modes. Pair comparison is order independent. Detector source identifiers
are resolved through caller supplied source mappings before comparison; an
incomplete mapping cannot establish a match. Repeated reports can establish the
same pair, while unrelated findings have no effect.

Promotion requires a complete snapshot, independently attested execution, and a
successful detector process. A shared file, a single matching frame, a different
operation at one location, or process failure cannot reproduce a finding. The
assessment retains stronger existing evidence and uses the same availability
message for card and summary, including the confirmed empty case.

Inputs contain normalized locations, access modes, trusted fingerprint
associations, and scope metadata only. Raw stacks, addresses, and source text are
neither accepted nor retained. The caller remains responsible for authorization,
execution attestation, source mapping, snapshot consistency, and publication.
