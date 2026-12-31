# Conditional lock order paths

`findConditionalLockOrderInversions` compares caller-normalized acquisition
paths. Each path represents one feasible control-flow path in one execution
context. Its acquisition list is ordered, and each adjacent pair contributes a
lock-order observation at the location of the first acquisition. The caller
supplies canonical lock identities, context identities, locations, and explicit
mutual `mayRunConcurrentlyWith` declarations; this helper does not parse source
or determine whether contexts really overlap.

Each condition assignment uses a stable `conditionId` shared by every path
testing the same immutable condition, plus its boolean value. Paths with
opposite values for a shared identity are incompatible and cannot witness an
inversion. Equal display names from separate scopes must have different
identities. An empty assignment list is unconditional and is compatible with
any assignment. Assignments absent from one path make no claim about that
condition. The caller must split paths where branch constraints differ.

An inversion is reported only when two distinct, mutually concurrent contexts
contain opposite adjacent orders for the same pair of locks and their known
assignments are compatible. Findings retain all candidate path witnesses and
both acquisition locations. If either path has incomplete guard information,
the pair is returned as unresolved rather than treated as feasible. An
incomplete overall inventory is marked in the result and cannot establish that
unobserved paths do not exist.

The function accepts at most 2,000 paths, 100 acquisitions and 100 assignments
per path, and evaluates at most 50,000 adjacent-edge pairs. Exceeding a bound or
providing malformed normalized data raises `NormalizationError`. Results are
advisory `model_inferred` evidence only: they do not run a detector, prove a
deadlock, or establish runtime feasibility. Input normalization, immutable
condition identity, path completeness and concurrency declarations remain the
caller's responsibility.
