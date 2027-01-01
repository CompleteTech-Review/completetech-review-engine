# Sandbox disposal interleaving

The tool-pack runner waits for the sandbox executor, and the executor waits for
session disposal before returning a successful report. If disposal rejects, the
executor rejects the invocation; that report is never normalized or ingested. If
the caller is aborted while disposal is pending, the runner reports cancellation
after the executor settles, even when disposal rejects. The sibling invocation
keeps its own session, snapshot binding, report and provenance, so its successful
normalization and ingestion can complete independently.

The focused test holds both disposals with deferred promises to assert either
settlement order, checks one disposal for each acquired session, and invokes the
same executor successfully again after the interleaving. A two-success control
confirms that both reports are normalized and ingested when neither cleanup nor
cancellation fails. These checks use the real runner and offline sandbox executor
with an injected backend; they do not provision isolation infrastructure, install
tools or exercise caching.
