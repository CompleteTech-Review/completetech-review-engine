# Incremental smoke current-head guard

`runIncrementalWorkflowSmokeWithHeadGuard` is an internal, opt-in wrapper around
the offline incremental workflow smoke runner. Its injected reader receives only
the supplied tenant, repository and pull request number. The wrapper captures
the expected head by reading it before the workflow starts, then checks the same
scope immediately before every specialist and finding verifier dispatch. An
unavailable, malformed or different head fails the verifier stage and prevents
later handlers from starting.

After the smoke runner finishes, the wrapper reads the head once more before it
releases the result. If this read is unavailable or differs, the wrapper marks
the result failed, prevents `finish`, and returns no verification outcomes,
including outcomes from verifiers that had already completed. A mismatch on the
initial read starts no specialist or verifier work. Handler response identity
checks from the underlying runner still apply.

The observation window starts with the initial current-head read and ends with
the final read immediately before returning. This bounds the interval during
which dispatch and verification outcomes are treated as belonging to the
expected head. It cannot prevent a push after the final observation, prove that
the injected reader is authoritative, cancel an already-running handler, or
establish production publication safety. This remains an offline internal seam;
preset registration, fallback, storage and publication are unchanged.
