# Payment failure episode handoff

`observePaymentFailureEpisode` combines the pure `calculatePaymentGrace` result
with an injected store. The first observation for an account and episode establishes
the original failure time and prior access. Later observations reuse those facts,
even if a redelivered event carries different values. Grace duration remains caller
configuration and is evaluated against the retained failure time.

The store's `transact` operation must serialize updates for a key and commit the
returned record atomically. That record contains the current access and status,
latched verified recovery time, and the billing owner notification intent. The
account and episode pair forms the key, so one notification can be queued per
episode while a new episode can queue its own. A commit failure must leave both
episode state and notification intent uncommitted for safe retry. The included
in-memory store meets this contract within one process; a multi-process or restart
durable adapter must provide equivalent transactional guarantees.

At the exact expiry instant, full access becomes read-only. Existing read-only or
absent access is preserved, and history remains represented as read-only. A verified
recovery is latched, preventing late failure deliveries from returning the episode
to grace or expired status. This module does not send notifications, contact a payer,
enable billing, or select a grace duration. The caller supplies verification,
configuration, a persistent store where required, and notification delivery.
