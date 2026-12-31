# Helm named container port protocol comparison

`compareHelmContainerPortProtocols` compares two caller-normalized Helm render inventories. It reports a transition when a retained named port in a retained workload container changes its port number or effective protocol. Kubernetes treats an omitted container port protocol as TCP, so omitted and explicit `TCP` compare equally, while `UDP` to omitted is reported as `UDP` to `TCP` even if the number stays the same.

A declaration is paired by workload namespace, kind and name, then container name and port name. Repeated named ports in a container are ambiguous and produce a deterministic diagnostic; the comparator suppresses that port's comparison. Repeated workload identities are treated as ambiguous as well. Template order and source path do not affect pairing or finding order.

Inputs must be normalized rendered workload declarations. The helper validates paths, identities, ports, protocol values and bounded inventory sizes before comparing. Incomplete or failed renders return an inconclusive result with no findings. Findings carry `static_tool` evidence, which is also the result's evidence ceiling.

This supported subset covers pod declarations only. It does not resolve Services, allocate host ports, execute Helm or sandbox tools, change policy, or establish live integration behavior. Callers own rendering and normalization; no GitHub access or external service is needed by this comparator.
