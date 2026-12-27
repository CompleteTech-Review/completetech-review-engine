# Tool artifact pins

Pack-runner artifacts include a `toolPack` object inside the encrypted normalized
result. It records the selected tool ID, exact version, normalizer, configuration
reference and admitted snapshot identity (tenant, run, head, snapshot ID and
content hash). The runner supplies these values from the trusted selection, not
from the report. The runtime validates their shape, checks the tool and version
against trusted provenance, checks the normalizer against the ingestion format,
and checks the snapshot tenant, run and head against the artifact binding.
SARIF tool claims must also agree with the trusted provenance. JSON pack reports
must have executed origin.

The runtime trusts its caller to authorize the pack, configuration, snapshot and
provenance; these checks do not establish their authority or prove execution.
Pins are included in the plaintext digest and authenticated encryption, so a
replay with the same binding and content is idempotent while a changed pin
conflicts. The existing source and normalized plaintext size limits still apply,
including the space taken by pins. Ordinary ingestion omits `toolPack`; existing
artifacts remain readable without it. Earlier artifacts cannot gain pins without
creating a new artifact.

The evaluation regression gate for updates and universal coverage of artifacts
outside this pack runner remain separate work. Live execution, a trusted
configuration registry and sandbox verification are not provided here.
