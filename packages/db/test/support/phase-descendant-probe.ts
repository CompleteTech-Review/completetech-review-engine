/** Shared lifecycle-test command; readiness means TERM resistance is installed. */
export function phaseDescendantProbe(options: {
  childMarker: string;
  grandchildMarker: string;
  exitOnReady: boolean;
  grandchildStartupDelayMs?: number;
}): string {
  const grandchild = `setTimeout(() => {
    process.on('SIGTERM', () => {});
    require('node:fs').writeFileSync(${JSON.stringify(options.grandchildMarker)}, String(process.pid));
    if (process.send) process.send({ready:true});
    setTimeout(() => {}, 15000);
  }, ${options.grandchildStartupDelayMs ?? 0});`;
  return `require('node:fs').writeFileSync(${JSON.stringify(options.childMarker)}, String(process.pid));
    const descendant = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grandchild)}], {stdio:['ignore','inherit','inherit','ipc']});
    descendant.once('message', message => {
      if (message?.ready === true && ${options.exitOnReady}) process.exit(0);
    });
    descendant.once('error', () => process.exit(1));
    setTimeout(() => process.exit(2), 15000);`;
}
