import { relative, sep } from 'node:path';
import { BaseSequencer, type TestSpecification } from 'vitest/node';
import durations from './service-durations.json' with { type: 'json' };

// Median Vitest file times from the five hosted runs in docs/operations/database-ci-shards.md.
// A missing timing (including a newly added file) must never exclude a specification.
const milliseconds = new Map(Object.entries(durations));
const typicalFileMs = 1_224;
const smokeStepsMs = 12_000;
const workers = 2;

export class ServiceSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { root, shard } = this.ctx.config;
    if (shard?.count !== 2) return super.shard(files);

    const weighted = files.map((file) => {
      const path = relative(root, file.moduleId).split(sep).join('/');
      return { file, path, duration: milliseconds.get(path) ?? typicalFileMs };
    });
    // Both runners must agree even if filesystem discovery orders differ.
    weighted.sort(
      (a, b) => b.duration - a.duration || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
    );

    // Shard one also runs discovery, catalog, audit, migration and fixture checks.
    // Convert their wall time to worker time. Seed each shard before balancing the rest.
    const first: TestSpecification[] = [];
    const second: TestSpecification[] = [];
    let difference = smokeStepsMs * workers;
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
