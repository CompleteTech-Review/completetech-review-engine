# Internal installer authorization binding

Installer setup completion is an internal callback step. It associates the user
who completed GitHub user authorization with one pending app installation. This
does not create an account link, change tenant membership or entitlements, expose
a public route, or register a GitHub App.

The callback consumes a pending setup through a local store that atomically checks
the initiating browser binding and expiry and permits one successful claim. The
record supplies the trusted GitHub App ID and installation ID. GitHub's
`installation_id` setup query is only a hint; it never chooses or overrides that
binding. After claiming, the callback uses the existing GitHub user client to
identify the authorized user and enumerate accessible repositories for the
trusted app and installation. It returns only the verified GitHub user ID and
installation ID. Missing access denies completion, and provider/store failures
return a value-free unavailable result.

Tenant login in [GitHub user sessions](github-user-sessions.md) is a separate
flow. It creates a tenant-scoped session after checking membership and repository
permissions, with encrypted credentials, CSRF protections, and session lifecycle
controls. Installer completion only confirms an authorized user's access to a
pending installation; it creates no tenant session and grants no tenant access.

The module is not wired to an HTTP route or durable pending-setup store. Those
integration and deployment decisions remain open. Tests use a synthetic GitHub
transport and local one-use store; they do not establish live GitHub consent or
production callback deployment.
