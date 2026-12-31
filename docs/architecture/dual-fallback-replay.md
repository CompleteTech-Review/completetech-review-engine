# Fallback validation into independent dual replay

`dual-fallback-replay.test.ts` composes the pure approved fallback decision with
the offline concurrent independent dual runner. Synthetic registry snapshots
start with separate deep and verifier vendors. The preferred verifier is
unavailable, the next healthy candidate shares the deep vendor, and another
healthy candidate also shares that vendor despite resolving to the deep model's
canonical identity. Both same-vendor candidates are rejected by the fallback
decision's provider fingerprint check. That decision does not inspect canonical
model identity; the alias here does not test canonical-identity rejection. The
following approved candidate has an independent vendor and is the only eligible
choice.

The test passes the decision's selected identity and provider fingerprint to
the runner. It checks the ordered rejection reasons, concurrent dispatch and
vote attribution with either tier completing first. A reduced approved list
exhausts all candidates and produces no dispatch or vote. Another run changes
availability after fallback selection and while the deep branch begins; the
verifier's refreshed fallback validation refuses dispatch, so consensus and
finish stay blocked.

These fixtures use synthetic approval and registry data and make no provider
requests. The decision seam remains a point-in-time selector; this test's
dispatch callback explicitly models a refreshed availability check. It does
not establish production authorization, tenant binding, durable audit
recording, or live provider behavior. Those integration boundaries remain open.
