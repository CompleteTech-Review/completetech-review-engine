# Weighted retry quota fit

`assessRetryWeightedQuotaFit` checks whether the declared worst-case token use
of additional attempts fits each retry quota group's fixed token allowance. The
caller supplies complete group membership, a shared window identity, a maximum
original call count and total attempt cap for each operation, and one token cost
for each possible additional attempt in order. Initial attempts are excluded.
For an operation, each retry cost is multiplied by its maximum original call
count; those products are safely summed across the group.

A cost vector must have exactly `totalAttempts - 1` entries. A missing vector,
missing call bound, incomplete or mismatched membership, or differing window
identity makes the result `unknown`. Unsafe integer products or sums also make
the result `unknown`. A total equal to the fixed token allowance is `fits`; a
larger total is `exceeds`, with excess tokens reported. Contributions retain
source repository, revision, path and line and are ordered by operation ID.
Results use `static_tool` evidence and validator version `1.0.0`. Token capacity
is distinct from monetary currency and no currency conversion is performed.

Inputs are limited to 1,000 groups, operations, member IDs per group, and costs
per operation. Identifiers, token values, and source coordinates are validated
before analysis. The caller must bind normalized declarations and bounds to the
reviewed snapshot. This static evidence does not simulate refill, estimate
failure rates, predict observed retries, contact live providers, or change
runtime policy; it does not prove that declarations match runtime behavior.
