/** Trusted process-only configuration; requests cannot select a catalog identity. */
export function readMockObservationConfiguration(environment: NodeJS.ProcessEnv):
  | Readonly<{
      pin: Readonly<{ id: string; checksum: string }>;
      observer: Readonly<{ user: string; password: string }>;
    }>
  | undefined {
  const mode = environment['CTR_MOCK_OBSERVED_MODE'];
  const id = environment['CTR_MOCK_OBSERVED_MANIFEST_ID'];
  const checksum = environment['CTR_MOCK_OBSERVED_MANIFEST_CHECKSUM'];
  const user = environment['CTR_MOCK_OBSERVED_CATALOG_USER'];
  const password = environment['CTR_MOCK_OBSERVED_CATALOG_PASSWORD'];
  if ([mode, id, checksum, user, password].every((value) => value === undefined)) return;
  if (
    mode !== 'enabled' ||
    !id ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id) ||
    !checksum ||
    !/^[0-9a-f]{64}$/.test(checksum) ||
    !user ||
    !password
  )
    throw new Error('Invalid explicit observed mock configuration');
  return Object.freeze({
    pin: Object.freeze({ id, checksum }),
    observer: Object.freeze({ user, password }),
  });
}
