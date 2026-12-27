# Customer support and status page readiness

Issue #736 tracks customer support channels, support SLAs and a live status page
under CTR-OPS-005. The issue records that the channel, response targets and
status-page provider require owner and operations input. No approved customer
support channel or SLA, status-page provider, public URL or live-page evidence
was found in the checked-in material. Neither acceptance criterion is established.
This document is an operations handoff, not a customer-facing promise.

## Support channel and SLA

The product owner and operations need to select and staff the customer contact
channels, including an escalation route and coverage outside normal hours. They
must approve and publish the SLA: eligible customers and request types, severity
definitions, initial response and subsequent update targets, coverage hours and
time zone, measurement start and stop, exclusions, and escalation procedure.
Record the approved public contact and SLA location and evidence that the channel
receives and routes requests. Until then, no response target or availability is
promised here. The engineering objectives in [runtime SLOs](runtime-slos.md) are
not customer support SLAs.

## Status page

The owner must select a provider and public address and assign responsibility for
publishing and maintaining incident updates. Operations must configure the page,
its service components and update process, publish the approved customer link,
and verify public access and an incident/update lifecycle in the target system.
Record the URL, verification time and evidence in the approved operational record.
A local document or application health endpoint does not establish a live public
status page. Incident response and on-call readiness are tracked in the
[incident handoff](incident-control-handoff.md) and [on-call guidance](alerting-on-call.md).
