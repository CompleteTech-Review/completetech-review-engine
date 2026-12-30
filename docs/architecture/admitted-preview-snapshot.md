# Admitted suggestion preview snapshot

`previewAdmittedSuggestions` validates the first admitted capture read and records
its complete stable representation before requesting a second read. It compares the
second read with that saved observation, so a reader that returns and then mutates
the same object cannot make a changed admission appear unchanged. Equivalent reads
may be separately allocated objects.

The request binding and reviewed identity are copied before the first asynchronous
read. Both reads and composition therefore use the same tenant, run, repository,
pull request and head identity even if the caller mutates its objects while a read
is pending. A mismatch or cancellation rejects without returning a payload. A
successful result retains the original reviewed commit and has no writes. This is
an offline preview only; it does not publish to GitHub or create a continuing
authorization lease.

If a suggestion cannot be proven against the admitted snapshot, normal comment
fallback remains in effect: the ordinary positioned review comment can still be
rendered without a suggestion block.
