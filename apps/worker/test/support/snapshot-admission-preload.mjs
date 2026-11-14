import process from 'node:process';
import { createLoopbackFetch } from './snapshot-admission-loopback.mjs';

globalThis.fetch = createLoopbackFetch(
  globalThis.fetch,
  process.env.CTR_SNAPSHOT_TEST_LOOPBACK_ORIGIN,
);
