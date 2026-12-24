# Register the replacement specialist inventory

`registerSpecialists` is a trusted internal operation over the global manifest
registry. It reads the fixed 30 files in `schemas/specialists` from the checkout,
validates all of them and their catalog identities and `0.2.0` versions before
writing, then registers each through the existing registry. Run from a trusted,
reviewed checkout with the repository inventory present; the built package alone
does not include those files. Do not expose this capability or the registry pool
to request or tenant input. Provisioning credentials and database access are the
operator's responsibility.

For example, from a TypeScript operator script in the repository with a trusted
pool and migrated schema already configured:

```ts
import { createAgentManifestRegistry, registerSpecialists } from '@ctr/db';

const registry = createAgentManifestRegistry(pool, { schema: 'public', registrar: 'operator' });
const records = await registerSpecialists(registry);
for (const { key, version, checksum } of records) console.log(key, version, checksum);
```

Each registry write commits separately. An error stops the operation and may leave
a partial inventory; no returned list means completion was not established.
Investigate the error and existing key/version records. Identical registrations
are idempotent, so retry the complete operation after correcting the problem.
A conflicting or unverifiable existing record fails closed; do not overwrite it
or mutate a referenced manifest. Follow [manifest rotation](agent-manifest-rotation.md)
for version and retention decisions. A successful return contains all 30 verified
records. This operation neither binds a manifest to a run nor enables an agent,
and it does not resolve the inventory's planned references or establish runtime
readiness. See [inventory](../architecture/specialist-inventory.md).
