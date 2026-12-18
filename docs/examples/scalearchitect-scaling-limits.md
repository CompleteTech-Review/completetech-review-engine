# ScaleArchitect scaling limits

These examples use fictional workloads and limits. They illustrate sizing arithmetic and unit labels.
The issue caps findings at `model_inferred` when CI evidence is absent.

## Replica ceiling

Estimate the replica count by dividing the incoming rate by the service rate per replica and rounding
up to a whole replica. The examples assume equal service rates for each replica and a fixed arrival
rate.

| Case              | Incoming rate  | Capacity per replica      | Replica limit | Replicas needed | Result      |
| ----------------- | -------------- | ------------------------- | ------------- | --------------- | ----------- |
| Fractional demand | 105 requests/s | 50 requests/s per replica | 4 replicas    | 3 replicas      | Below limit |
| At the cap        | 200 requests/s | 50 requests/s per replica | 4 replicas    | 4 replicas      | At limit    |
| Over the cap      | 201 requests/s | 50 requests/s per replica | 4 replicas    | 5 replicas      | Above limit |

## Queue drain window

With a nonempty backlog and constant rates, subtract arrivals from service to get the net drain
rate. If the rate is positive, divide the backlog by that rate and round up to a whole second. When
service equals or falls below arrivals, the example reports no finite drain time.

| Case                | Backlog      | Arrival rate  | Service rate  | Drain window | Estimated drain time | Result       |
| ------------------- | ------------ | ------------- | ------------- | ------------ | -------------------- | ------------ |
| With headroom       | 250 messages | 40 messages/s | 60 messages/s | 30 s         | 13 s                 | Below limit  |
| At the deadline     | 600 messages | 40 messages/s | 60 messages/s | 30 s         | 30 s                 | At limit     |
| Misses the deadline | 601 messages | 40 messages/s | 60 messages/s | 30 s         | 31 s                 | Above limit  |
| Balanced rates      | 600 messages | 60 messages/s | 60 messages/s | 30 s         | No finite drain time | Cannot drain |
| Growing backlog     | 600 messages | 61 messages/s | 60 messages/s | 30 s         | No finite drain time | Cannot drain |

## Cache budget

Compare the configured allocation and the budget in bytes. The allocation uses kibibytes (KiB)
and the budget uses mebibytes (MiB).

| Case         | Cache allocation | Cache budget | Allocation in bytes | Result      |
| ------------ | ---------------- | ------------ | ------------------- | ----------- |
| Under budget | 1,023 KiB        | 1 MiB        | 1,047,552 bytes     | Below limit |
| At budget    | 1,024 KiB        | 1 MiB        | 1,048,576 bytes     | At limit    |
| Over budget  | 1,025 KiB        | 1 MiB        | 1,049,600 bytes     | Above limit |
