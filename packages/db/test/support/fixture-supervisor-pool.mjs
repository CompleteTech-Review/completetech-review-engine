/** Own native clients from construction through their actual end events. */
export function createSupervisorPool(pg, options, onError) {
  const endings = [];
  class TrackedClient extends pg.Client {
    constructor(...args) {
      super(...args);
      endings.push(new Promise((resolve) => this.once('end', resolve)));
      this.on('error', onError);
    }
  }
  const pool = new pg.Pool({ ...options, Client: TrackedClient });
  pool.on('error', onError);
  let ending;
  return {
    pool,
    end() {
      if (!ending) {
        ending = Promise.resolve().then(async () => {
          let failure;
          let failed = false;
          try {
            await pool.end();
          } catch (error) {
            failed = true;
            failure = error;
          }
          // Initialization has finished before this method is called, so no new
          // setup query can create a client after pool.end begins.
          await Promise.all(endings);
          if (failed) throw failure;
        });
      }
      return ending;
    },
  };
}
