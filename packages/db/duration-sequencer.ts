import { relative, sep } from 'node:path';
import { BaseSequencer, type TestSpecification } from 'vitest/node';
import owned from './owned-durations.json' with { type: 'json' };
import service from './service-durations.json' with { type: 'json' };

// Timings are estimates only. Every discovered file must still be selected.
const workers = 2;

abstract class DurationSequencer extends BaseSequencer {
  protected abstract readonly milliseconds: ReadonlyMap<string, number>;
  protected abstract readonly typicalFileMs: number;
  protected abstract readonly smokeStepsMs: number;

  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { root, shard } = this.ctx.config;
    if (shard?.count !== 2) return super.shard(files);

    const weighted = files.map((file) => {
      const path = relative(root, file.moduleId).split(sep).join('/');
      return { file, path, duration: this.milliseconds.get(path) ?? this.typicalFileMs };
    });
    // Both runners must agree even if filesystem discovery orders differ.
    weighted.sort(
      (a, b) => b.duration - a.duration || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
    );

    // Shard one also runs discovery, catalog, audit, migration and fixture checks.
    // Convert their wall time to worker time. Seed each shard before balancing the rest.
    const first: TestSpecification[] = [];
    const second: TestSpecification[] = [];
    let difference = this.smokeStepsMs * workers;
    for (const { file, duration } of weighted) {
      if (second.length > 0 && (first.length === 0 || difference <= 0)) {
        first.push(file);
        difference += duration;
      } else {
        second.push(file);
        difference -= duration;
      }
    }
    return shard.index === 1 ? first : second;
  }
}

export class OwnedSequencer extends DurationSequencer {
  protected readonly milliseconds = new Map(Object.entries(owned));
  protected readonly typicalFileMs = 2_000;
  protected readonly smokeStepsMs = 4_000;
}

export class ServiceSequencer extends DurationSequencer {
  protected readonly milliseconds = new Map(Object.entries(service));
  protected readonly typicalFileMs = 23;
  protected readonly smokeStepsMs = 11_000;
}
