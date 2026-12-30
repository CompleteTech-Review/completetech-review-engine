# Scheduled redrive history

The worker test `apps/worker/test/scheduled-redrive-history.test.ts` drives the
real five-minute schedule and redrive decision with an injected clock, in-memory
confirmed attempts, and a claim callback. It checks a retry held until its
eligibility boundary, an unresolved accepted request preventing a duplicate,
exponential delay before the next retry, an alert condition at three confirmed
failures, and confirmed success preventing later retries. The same delivery ID
is listed for Review and Planner; all four per-app metric outcomes are asserted
on every scheduled step, including zero values.

This is an offline behavior check only. The clock, history and claim are in
memory, and the test does not exercise REST transport, durable claims, notification
services, concurrent workers, or live metric delivery. Production correctness for
those integrations still depends on their durable implementations and operational
verification.
