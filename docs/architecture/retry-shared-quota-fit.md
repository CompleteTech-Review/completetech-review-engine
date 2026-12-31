# Shared retry quota fit

`assessRetrySharedQuotaFit` checks whether the declared worst-case additional
attempt capacity of operations in each retry quota group fits that group's
allowance. The caller supplies normalized group membership, a shared window
identity, the maximum original calls for each operation, and its total attempt
cap (including the original call). For each operation the validator calculates
`maxOriginalCalls × (totalAttempts − 1)` and then safely adds those values for
the quota group. Original calls do not consume the retry allowance.

Each group declares its complete list of operation IDs. A missing or wrongly
assigned member makes the group result `unknown`; a differing window identity
also makes it `unknown`. Missing call or attempt bounds yield `unknown`, as do
unsafe integer products or sums. An exact allowance fit is `fits`; a larger
sum is `exceeds`, with the excess reported. Results retain each operation's
source repository, revision, path and line, and use deterministic version
`1.0.0` with `static_tool` evidence.

Inputs are limited to 1,000 groups, 1,000 operations, and 1,000 member IDs per
group. Identifiers and source coordinates are validated before analysis. The
caller must bind these normalized declarations and bounds to the reviewed
snapshot. This evidence describes only declared capacity; it does not estimate
failure rates, predict observed retries, simulate a service, or prove that the
declared inputs match runtime behavior.
