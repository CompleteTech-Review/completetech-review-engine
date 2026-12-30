# Authorized head alert source

`createAuthorizedAlertSource` decorates a paginated code-scanning alert source
with a trusted, injected single-repository Security permission reader. The
wrapper captures the admitted installation, repository and head when it is
created. Permission observations must match all three values and report
`security: read` or `security: write`.

For each page, the wrapper checks permission before starting the underlying
read and again after it finishes. A missing, unknown, insufficient or
out-of-scope permission raises `AlertPermissionUnavailableError`. A page that
was pending during revocation is discarded. The wrapper propagates cancellation
to the reader and underlying source and checks cancellation before returning a
page. Callers should pass the wrapped source to `ingestHeadScanningAlerts`; its
existing scope checks still validate the returned page and observations.

The permission reader is the trust boundary and must obtain a fresh observation
from the server-side authorization layer for each call. Alert content and the
page source cannot establish permission. The checks narrow the window in which
revoked access can be used, but they cannot make remote permission state atomic
with an alert read. The wrapper proves neither completeness of the source's
enumeration nor authoritative live GitHub behavior. It performs no token
minting, API request, scan, storage or normalizer change.
