# Helm pod termination hook fit

This internal evidence check compares normalized pod template observations before and after a change. It binds each result to workload kind, namespace, workload name, container name, template path, and document index. For each container it accepts only a declared nonnegative integer `terminationGracePeriodSeconds` and an exact exec command of `sleep` plus a bounded duration (seconds, minutes, or hours, with up to three fractional digits). Containers are evaluated independently, including sidecars.

New findings distinguish a sleep duration equal to the explicit grace period from one that exceeds it. Unspecified grace periods, non-sleep or arbitrary exec handlers, malformed durations, and incomplete renders are left unassessed. The comparison says only that the declared sleep consumes or exceeds the declared limit; it makes no prediction about shutdown behavior or runtime extensions. Evidence is capped at `static_tool`.
