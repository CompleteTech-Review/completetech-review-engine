// Shared by the interrupted-owner fixture and its PID-publication regression test.
export const ownerPhaseScript = `
  const { writeFileSync, renameSync } = require('node:fs');
  process.on('SIGTERM', () => {});
  const pidFile = process.env.CTR_OWNER_PID_FILE;
  writeFileSync(pidFile + '.pending', String(process.pid));
  renameSync(pidFile + '.pending', pidFile);
  setInterval(() => {}, 1000);
`;
