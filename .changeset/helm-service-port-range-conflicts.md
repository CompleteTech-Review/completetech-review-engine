---
'@ctr/evidence': patch
---

Add an offline internal Helm Service NodePort conflict detector that finds explicit `(nodePort, protocol)` collisions across namespaces and within a single Service, defaults omitted protocol to TCP, distinguishes automatic and nonallocating ports, deduplicates identical document observations, gates conflicts on complete cluster-scoped renders, and caps evidence at `static_tool`.
