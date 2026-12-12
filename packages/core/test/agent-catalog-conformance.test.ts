import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AGENT_CATALOG } from '../src/agent-catalog.js';
import { AGENT_COUNT } from '../src/agent.js';

const planningMirror = z.object({
  items: z.array(
    z.object({
      key: z.string(),
      level: z.string(),
      title: z.string(),
      milestone: z.string().nullish(),
    }),
  ),
});

// E12 and E15 use the bracketed specialist number and name on manifest tasks.
const manifestTaskTitle = /^\[(\d{2}) ([^\]\r\n]+)\] Manifest:/;

function plannedCatalogMetadata(input: unknown) {
  return planningMirror
    .parse(input)
    .items.flatMap(({ key, level, title, milestone }) => {
      if (level !== 'Task' || !/^CTR-E(?:12|15)-/.test(key)) return [];
      const match = manifestTaskTitle.exec(title);
      if (!match) return [];
      return [{ number: Number(match[1]), name: match[2], milestone }];
    })
    .sort((left, right) => left.number - right.number);
}

describe('specialist catalog conformance with approved planning metadata', () => {
  it('reads numbered manifest tasks in order and skips unrelated rows', () => {
    const editorTask = {
      key: 'CTR-E12-F01-T01',
      level: 'Task',
      title: '[02 Sample Editor] Manifest: editorial metadata',
      milestone: 'M1',
    };

    expect(
      plannedCatalogMetadata({
        items: [
          {
            ...editorTask,
            key: 'CTR-E15-F01-T01',
            title: '[10 Sample Reader] Manifest: reading metadata',
            milestone: 'M3',
          },
          editorTask,
          { ...editorTask, key: 'CTR-E11-F01-T01' },
          { ...editorTask, key: 'CTR-E12-F02', level: 'Feature' },
          {
            ...editorTask,
            key: 'CTR-E12-F01-T02',
            title: '[02 Sample Editor] Checklist: editorial metadata',
          },
          { key: 'CTR', level: 'Program', title: 'Example program', milestone: null },
        ],
      }),
    ).toEqual([
      { number: 2, name: 'Sample Editor', milestone: 'M1' },
      { number: 10, name: 'Sample Reader', milestone: 'M3' },
    ]);
  });

  it('matches every planned specialist by number, name, and milestone', () => {
    const mirror = new URL('../../../planning/manifest.json', import.meta.url);
    const expected = plannedCatalogMetadata(JSON.parse(readFileSync(mirror, 'utf8')));
    const actual = AGENT_CATALOG.map(({ number, name, milestone }) => ({
      number,
      name,
      milestone,
    })).sort((left, right) => left.number - right.number);

    expect(expected).toHaveLength(AGENT_COUNT);
    expect(actual).toEqual(expected);
  });
});
