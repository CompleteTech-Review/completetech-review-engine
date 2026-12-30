# Outbox replay across dispatcher replacement

`packages/queue/test/outbox-restart.test.ts` exercises the outbox dispatcher with
one stateful in-memory store and two separate `OutboxDispatcher` instances. The
fake keeps one opaque reference, lease owner and epoch, expiry, attempt count,
retry due time, and confirmed state. Its controllable clock advances beyond the
first lease while that dispatcher's successful send is waiting for confirmation.
The replacement dispatcher then reclaims the same reference with a new owner and
epoch and confirms it. Releasing the old confirmation returns a stale result;
the old lease also cannot defer the new lease. Both queue sends receive the same
opaque reference, and another pass finds no confirmed work.

A second scenario makes the first send outcome uncertain. The fake store records
the dispatcher's backoff due time. A replacement dispatcher cannot claim before
that time, then reclaims and confirms the same reference when the fake clock
reaches it. This checks retry scheduling across dispatcher objects.

The fake supplies a single shared state whose claim and retry transitions remain
available when the dispatcher object changes. Its owner, epoch, lease-expiry,
confirmation, and due-time checks model the store contract in one process. The
delayed confirmation lets the test order a lease expiry and a replacement claim
before the stale confirmation commits. This demonstrates the dispatcher's
interaction with those modeled rules; it does not implement or prove database
transactions, storage durability, process or host restart recovery, concurrent
database isolation, or queue persistence. It also does not provision a queue,
exercise hosted infrastructure, or establish notification coverage. Those
guarantees require the real store, queue, and deployment evidence.
