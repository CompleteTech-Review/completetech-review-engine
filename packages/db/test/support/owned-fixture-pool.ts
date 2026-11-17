import { Client, Pool, type PoolClient, type PoolConfig } from 'pg';

type Callback = (
  err: Error | undefined,
  client?: PoolClient,
  done?: (err?: Error | boolean) => void,
) => void;

/** Fixture-local admission control. Native query intentionally continues to use this.connect. */
export class OwnedFixturePool extends Pool {
  private sealed = false;
  private readonly closingError = new Error('disposable PostgreSQL fixture is closing');
  private readonly pending = new Set<{ cancel(): void }>();
  private delegates = 0;
  private leases = 0;
  private readonly clients = new Set<Client>();
  private readonly waiters = new Set<() => void>();
  readonly failures: unknown[] = [];

  /** Live accounting; a failed release deliberately remains outstanding. */
  cleanupStatus() {
    return { delegates: this.delegates, leases: this.leases, clients: this.clients.size };
  }

  constructor(config: PoolConfig) {
    const clients = new Set<Client>();
    let changed = () => {};
    let failed = (_error: unknown) => {};
    // pg-pool supports config.Client; tests can supply a controlled client constructor.
    const BaseClient = (config as PoolConfig & { Client?: typeof Client }).Client ?? Client;
    class ObservedClient extends BaseClient {
      constructor(options?: ConstructorParameters<typeof Client>[0]) {
        super(options);
        clients.add(this);
        this.on('error', (error) => failed(error));
        this.once('end', () => {
          clients.delete(this);
          changed();
        });
      }
    }
    super({ ...config, Client: ObservedClient } as PoolConfig);
    this.clients = clients;
    changed = () => this.notify();
    failed = (error) => this.failures.push(error);
    this.on('error', (error) => this.failures.push(error));
  }

  private notify(): void {
    for (const listener of this.waiters) listener();
  }
  private waitFor(predicate: () => boolean): Promise<void> {
    if (predicate()) return Promise.resolve();
    return new Promise((resolve) => {
      const check = () => {
        if (predicate()) {
          this.waiters.delete(check);
          resolve();
        }
      };
      this.waiters.add(check);
      check();
    });
  }
  seal(): void {
    this.sealed = true;
  }
  cancelPending(): void {
    for (const request of [...this.pending]) request.cancel();
  }
  drained(): Promise<void> {
    return this.waitFor(() => this.delegates === 0 && this.leases === 0);
  }
  // Never end the native pool while its queued connect callbacks can be stranded.
  finalize(): Promise<void> {
    return this.waitFor(() => this.delegates === 0).then(() => this.end());
  }
  clientsEnded(): Promise<void> {
    return this.waitFor(() => this.clients.size === 0);
  }

  override connect(): Promise<PoolClient>;
  override connect(
    callback: (
      err: Error | undefined,
      client: PoolClient | undefined,
      done: (release?: Error | boolean) => void,
    ) => void,
  ): void;
  override connect(
    callback?: (
      err: Error | undefined,
      client: PoolClient | undefined,
      done: (release?: Error | boolean) => void,
    ) => void,
  ): Promise<PoolClient> | void {
    if (!callback)
      return new Promise<PoolClient>((resolve, reject) => {
        this.acquire((error, client) => (error ? reject(error) : resolve(client!)));
      });
    // pg invokes error callbacks without a client or release function, despite its declaration.
    this.acquire((...args) => {
      Reflect.apply(callback, undefined, args);
    });
  }
  private acquire(callback: Callback): void {
    if (this.sealed) {
      callback(this.closingError);
      return;
    }
    let settled = false;
    let terminated = false;
    const finish = () => {
      if (!terminated) {
        terminated = true;
        this.delegates--;
        this.notify();
      }
    };
    const request = {
      cancel: () => {
        if (settled) return;
        settled = true;
        this.pending.delete(request);
        try {
          callback(this.closingError);
        } catch (error) {
          this.failures.push(error);
        }
      },
    };
    this.pending.add(request);
    this.delegates++;
    try {
      super.connect((error, client, done) => {
        if (settled) {
          if (client)
            setImmediate(() => {
              try {
                done();
                finish();
              } catch (failure) {
                this.failures.push(failure);
              }
            });
          else {
            if (error) this.failures.push(error);
            finish();
          }
          return;
        }
        settled = true;
        this.pending.delete(request);
        if (error || !client) {
          finish();
          try {
            callback(error);
          } catch (failure) {
            this.failures.push(failure);
            throw failure;
          }
          return;
        }
        this.leases++;
        const nativeRelease = client.release;
        let released = false;
        const release: PoolClient['release'] = (failure) => {
          try {
            nativeRelease(failure);
            if (!released) {
              released = true;
              this.leases--;
              this.notify();
            }
          } catch (err) {
            this.failures.push(err);
            throw err;
          }
        };
        client.release = release;
        finish();
        try {
          callback(undefined, client, release);
        } catch (failure) {
          this.failures.push(failure);
          throw failure;
        }
      });
    } catch (error) {
      finish();
      if (!settled) {
        settled = true;
        this.pending.delete(request);
        callback(error as Error);
      } else throw error;
    }
  }
}
