import { describe, expect, it } from 'vitest';
import {
  compareFrameworkLintProcessorCoverage,
  FRAMEWORK_PROCESSOR_COVERAGE_LIMITS,
  FRAMEWORK_PROCESSOR_COVERAGE_VERSION,
  type FrameworkLintProcessorSnapshotInput,
  type FrameworkProcessorIdentity,
} from '../src/framework-lint-processor-coverage.js';
import type { FrameworkRuleSetInventoryEntry } from '../src/framework-rule-selection.js';

const provenance = { toolName: 'eslint', toolVersion: '10.0.0', tier: 0 as const };

const vueProcessorV1: FrameworkProcessorIdentity = {
  plugin: 'eslint-plugin-vue',
  pluginVersion: '9.28.0',
  processor: 'vue/.vue',
};

const vueProcessorV2: FrameworkProcessorIdentity = {
  plugin: 'eslint-plugin-vue',
  pluginVersion: '9.29.0',
  processor: 'vue/.vue',
};

const replacementProcessor: FrameworkProcessorIdentity = {
  plugin: 'eslint-plugin-vue-next',
  pluginVersion: '10.1.0',
  processor: 'vue-next/sfc',
};

const platformInventoryV1: FrameworkRuleSetInventoryEntry = {
  source: 'platform',
  configurationRef: 'platform-v1',
  ruleIds: ['vue/multi-word-component-names', 'vue/no-unused-vars'],
};

const repositoryInventoryV1: FrameworkRuleSetInventoryEntry = {
  source: 'repository',
  configurationRef: 'repo-v1',
  ruleIds: ['vue/multi-word-component-names', 'custom/repo-rule'],
};

const forkRuleSelection = (
  platformConfigRef = 'platform-v1',
  repositoryConfigRef = 'repo-v1',
  inventory: readonly FrameworkRuleSetInventoryEntry[] = [
    platformInventoryV1,
    repositoryInventoryV1,
  ],
) => ({
  selection: {
    snapshot: { baseRepositoryId: '42', headRepositoryId: '43' },
    repositoryConfigRef,
    platformConfigRef,
  },
  inventory,
  execution: { source: 'platform' as const, configurationRef: platformConfigRef },
});

const sameRepoRuleSelection = (
  repositoryConfigRef = 'repo-v1',
  inventory: readonly FrameworkRuleSetInventoryEntry[] = [
    platformInventoryV1,
    repositoryInventoryV1,
  ],
) => ({
  selection: {
    snapshot: { baseRepositoryId: '42', headRepositoryId: '42' },
    repositoryConfigRef,
    platformConfigRef: 'platform-v1',
  },
  inventory,
  execution: { source: 'repository' as const, configurationRef: repositoryConfigRef },
});

const message = (
  ruleId: string | null,
  line: number,
  options: { severity?: 1 | 2; fatal?: boolean } = {},
) => ({
  ruleId,
  line,
  severity: options.severity ?? 2,
  message: 'synthetic diagnostic',
  ...(options.fatal ? { fatal: true } : {}),
});

const reportFile = (filePath: string, messages: ReturnType<typeof message>[] = []) => ({
  filePath,
  messages,
  errorCount: messages.filter((item) => item.severity === 2).length,
  warningCount: messages.filter((item) => item.severity === 1).length,
  fatalErrorCount: messages.filter((item) => 'fatal' in item && item.fatal).length,
});

const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));

const changedFiles = [{ path: 'src/Card.vue', lines: [{ start: 10, end: 25 }] }];

function baselineSnapshot(
  overrides: Partial<FrameworkLintProcessorSnapshotInput> = {},
): FrameworkLintProcessorSnapshotInput {
  return {
    report: bytes([reportFile('src/Card.vue', [])]),
    provenance,
    origin: 'executed',
    changedFiles,
    ruleSelection: forkRuleSelection(),
    fileCoverage: {
      inventoryComplete: true,
      files: [{ path: 'src/Card.vue', status: 'completed', processor: vueProcessorV1 }],
    },
    processorCoverage: {
      inventoryComplete: true,
      blocks: [
        {
          path: 'src/Card.vue',
          blockId: 'script:setup',
          blockKind: 'script',
          virtualFilename: 'src/Card.vue/0_script.ts',
          processor: vueProcessorV1,
        },
        {
          path: 'src/Card.vue',
          blockId: 'template:default',
          blockKind: 'template',
          virtualFilename: 'src/Card.vue/1_template.js',
          processor: vueProcessorV1,
        },
      ],
    },
    ...overrides,
  };
}

function headSnapshot(
  overrides: Partial<FrameworkLintProcessorSnapshotInput> = {},
): FrameworkLintProcessorSnapshotInput {
  return {
    ...baselineSnapshot(),
    sourceBlocks: {
      inventoryComplete: true,
      files: ['src/Card.vue'],
      blocks: [
        {
          path: 'src/Card.vue',
          blockId: 'script:setup',
          blockKind: 'script',
          startLine: 1,
          endLine: 8,
        },
        {
          path: 'src/Card.vue',
          blockId: 'template:default',
          blockKind: 'template',
          startLine: 12,
          endLine: 20,
        },
      ],
    },
    ...overrides,
  };
}

describe('compareFrameworkLintProcessorCoverage', () => {
  it('attributes dropped embedded template block to processor, plugin version, and file', () => {
    const result = compareFrameworkLintProcessorCoverage({
      baseline: baselineSnapshot(),
      head: headSnapshot({
        fileCoverage: {
          inventoryComplete: true,
          files: [{ path: 'src/Card.vue', status: 'completed', processor: vueProcessorV2 }],
        },
        processorCoverage: {
          inventoryComplete: true,
          blocks: [
            {
              path: 'src/Card.vue',
              blockId: 'script:setup',
              blockKind: 'script',
              virtualFilename: 'src/Card.vue/0_script.ts',
              processor: vueProcessorV2,
            },
          ],
        },
      }),
    });

    expect(result).toEqual({
      version: FRAMEWORK_PROCESSOR_COVERAGE_VERSION,
      status: 'compared',
      configuration: {
        baseline: { source: 'platform', configurationRef: 'platform-v1' },
        head: { source: 'platform', configurationRef: 'platform-v1' },
      },
      tool: {
        baseline: { name: 'eslint', version: '10.0.0' },
        head: { name: 'eslint', version: '10.0.0' },
      },
      origin: { baseline: 'executed', head: 'executed' },
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      tier: 0,
      parseErrors: { baseline: [], head: [] },
      coverageLosses: [
        {
          path: 'src/Card.vue',
          blockId: 'template:default',
          blockKind: 'template',
          baselineProcessor: vueProcessorV1,
          headProcessor: vueProcessorV2,
          change: 'changed_line',
        },
      ],
      retainedCoverage: [
        {
          path: 'src/Card.vue',
          blockId: 'script:setup',
          blockKind: 'script',
          baselineProcessor: vueProcessorV1,
          headProcessor: vueProcessorV2,
          processorReplaced: false,
          change: 'changed_file',
        },
      ],
      sourceDeleted: [],
      indeterminate: [],
    });
    expect(Object.isFrozen(result)).toBe(true);
    if (result.status !== 'compared') return;
    expect(Object.isFrozen(result.coverageLosses)).toBe(true);
    expect(Object.isFrozen(result.coverageLosses[0])).toBe(true);
    expect(Object.isFrozen(result.coverageLosses[0]?.baselineProcessor)).toBe(true);
  });

  it('records null headProcessor when the processor is removed completely on head', () => {
    const result = compareFrameworkLintProcessorCoverage({
      baseline: baselineSnapshot(),
      head: headSnapshot({
        fileCoverage: {
          inventoryComplete: true,
          files: [{ path: 'src/Card.vue', status: 'completed', processor: null }],
        },
        processorCoverage: {
          inventoryComplete: true,
          blocks: [],
        },
      }),
    });

    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.coverageLosses).toEqual([
      {
        path: 'src/Card.vue',
        blockId: 'script:setup',
        blockKind: 'script',
        baselineProcessor: vueProcessorV1,
        headProcessor: null,
        change: 'changed_file',
      },
      {
        path: 'src/Card.vue',
        blockId: 'template:default',
        blockKind: 'template',
        baselineProcessor: vueProcessorV1,
        headProcessor: null,
        change: 'changed_line',
      },
    ]);
    expect(result.retainedCoverage).toEqual([]);
  });

  it('does not flag reordered virtual filenames when explicit stable block identities match', () => {
    const result = compareFrameworkLintProcessorCoverage({
      baseline: baselineSnapshot(),
      head: headSnapshot({
        processorCoverage: {
          inventoryComplete: true,
          blocks: [
            {
              path: 'src/Card.vue',
              blockId: 'template:default',
              blockKind: 'template',
              virtualFilename: 'src/Card.vue/0_template.js',
              processor: vueProcessorV1,
            },
            {
              path: 'src/Card.vue',
              blockId: 'script:setup',
              blockKind: 'script',
              virtualFilename: 'src/Card.vue/1_script.ts',
              processor: vueProcessorV1,
            },
          ],
        },
      }),
    });

    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.coverageLosses).toEqual([]);
    expect(result.retainedCoverage.map((item) => item.blockId)).toEqual([
      'script:setup',
      'template:default',
    ]);
    expect(JSON.stringify(result)).not.toContain('0_template.js');
    expect(JSON.stringify(result)).not.toContain('1_script.ts');
  });

  it('tracks two scripts in one component independently and flags dropping only one', () => {
    const dualBaseline = baselineSnapshot({
      processorCoverage: {
        inventoryComplete: true,
        blocks: [
          {
            path: 'src/Card.vue',
            blockId: 'script:module',
            blockKind: 'script',
            virtualFilename: 'src/Card.vue/0_script.ts',
            processor: vueProcessorV1,
          },
          {
            path: 'src/Card.vue',
            blockId: 'script:instance',
            blockKind: 'script',
            virtualFilename: 'src/Card.vue/1_script.ts',
            processor: vueProcessorV1,
          },
          {
            path: 'src/Card.vue',
            blockId: 'template:default',
            blockKind: 'template',
            virtualFilename: 'src/Card.vue/2_template.js',
            processor: vueProcessorV1,
          },
        ],
      },
    });

    const dualSourceBlocks = {
      inventoryComplete: true,
      files: ['src/Card.vue'],
      blocks: [
        { path: 'src/Card.vue', blockId: 'script:module', blockKind: 'script' as const },
        { path: 'src/Card.vue', blockId: 'script:instance', blockKind: 'script' as const },
        { path: 'src/Card.vue', blockId: 'template:default', blockKind: 'template' as const },
      ],
    };

    const retainedBoth = compareFrameworkLintProcessorCoverage({
      baseline: dualBaseline,
      head: headSnapshot({
        sourceBlocks: dualSourceBlocks,
        processorCoverage: {
          inventoryComplete: true,
          blocks: [
            {
              path: 'src/Card.vue',
              blockId: 'script:instance',
              blockKind: 'script',
              virtualFilename: 'src/Card.vue/0_script.ts',
              processor: vueProcessorV1,
            },
            {
              path: 'src/Card.vue',
              blockId: 'script:module',
              blockKind: 'script',
              virtualFilename: 'src/Card.vue/1_script.ts',
              processor: vueProcessorV1,
            },
            {
              path: 'src/Card.vue',
              blockId: 'template:default',
              blockKind: 'template',
              virtualFilename: 'src/Card.vue/2_template.js',
              processor: vueProcessorV1,
            },
          ],
        },
      }),
    });

    expect(retainedBoth.status).toBe('compared');
    if (retainedBoth.status !== 'compared') return;
    expect(retainedBoth.coverageLosses).toEqual([]);
    expect(retainedBoth.retainedCoverage.map((item) => item.blockId)).toEqual([
      'script:instance',
      'script:module',
      'template:default',
    ]);

    const droppedOneScript = compareFrameworkLintProcessorCoverage({
      baseline: dualBaseline,
      head: headSnapshot({
        sourceBlocks: dualSourceBlocks,
        processorCoverage: {
          inventoryComplete: true,
          blocks: [
            {
              path: 'src/Card.vue',
              blockId: 'script:instance',
              blockKind: 'script',
              virtualFilename: 'src/Card.vue/0_script.ts',
              processor: vueProcessorV1,
            },
            {
              path: 'src/Card.vue',
              blockId: 'template:default',
              blockKind: 'template',
              virtualFilename: 'src/Card.vue/1_template.js',
              processor: vueProcessorV1,
            },
          ],
        },
      }),
    });

    expect(droppedOneScript.status).toBe('compared');
    if (droppedOneScript.status !== 'compared') return;
    expect(droppedOneScript.coverageLosses).toEqual([
      {
        path: 'src/Card.vue',
        blockId: 'script:module',
        blockKind: 'script',
        baselineProcessor: vueProcessorV1,
        headProcessor: vueProcessorV1,
        change: 'changed_file',
      },
    ]);
    expect(droppedOneScript.retainedCoverage.map((item) => item.blockId)).toEqual([
      'script:instance',
      'template:default',
    ]);
  });

  it('treats processor replacement with equivalent coverage as retained without false losses', () => {
    const result = compareFrameworkLintProcessorCoverage({
      baseline: baselineSnapshot(),
      head: headSnapshot({
        fileCoverage: {
          inventoryComplete: true,
          files: [{ path: 'src/Card.vue', status: 'completed', processor: replacementProcessor }],
        },
        processorCoverage: {
          inventoryComplete: true,
          blocks: [
            {
              path: 'src/Card.vue',
              blockId: 'script:setup',
              blockKind: 'script',
              virtualFilename: 'virtual/card-a.ts',
              processor: replacementProcessor,
            },
            {
              path: 'src/Card.vue',
              blockId: 'template:default',
              blockKind: 'template',
              virtualFilename: 'virtual/card-b.js',
              processor: replacementProcessor,
            },
          ],
        },
      }),
    });

    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.coverageLosses).toEqual([]);
    expect(result.retainedCoverage).toEqual([
      {
        path: 'src/Card.vue',
        blockId: 'script:setup',
        blockKind: 'script',
        baselineProcessor: vueProcessorV1,
        headProcessor: replacementProcessor,
        processorReplaced: true,
        change: 'changed_file',
      },
      {
        path: 'src/Card.vue',
        blockId: 'template:default',
        blockKind: 'template',
        baselineProcessor: vueProcessorV1,
        headProcessor: replacementProcessor,
        processorReplaced: true,
        change: 'changed_line',
      },
    ]);
  });

  it('separates source block deletion and deleted component files from processor losses', () => {
    const blockDeleted = compareFrameworkLintProcessorCoverage({
      baseline: baselineSnapshot(),
      head: headSnapshot({
        processorCoverage: {
          inventoryComplete: true,
          blocks: [
            {
              path: 'src/Card.vue',
              blockId: 'script:setup',
              blockKind: 'script',
              virtualFilename: 'src/Card.vue/0_script.ts',
              processor: vueProcessorV1,
            },
          ],
        },
        sourceBlocks: {
          inventoryComplete: true,
          files: ['src/Card.vue'],
          blocks: [
            {
              path: 'src/Card.vue',
              blockId: 'script:setup',
              blockKind: 'script',
              startLine: 1,
              endLine: 8,
            },
          ],
        },
      }),
    });

    expect(blockDeleted.status).toBe('compared');
    if (blockDeleted.status !== 'compared') return;
    expect(blockDeleted.coverageLosses).toEqual([]);
    expect(blockDeleted.sourceDeleted).toEqual([
      {
        path: 'src/Card.vue',
        blockId: 'template:default',
        blockKind: 'template',
        reason: 'block_deleted',
        baselineProcessor: vueProcessorV1,
      },
    ]);
    expect(blockDeleted.retainedCoverage.map((item) => item.blockId)).toEqual(['script:setup']);

    const fileDeleted = compareFrameworkLintProcessorCoverage({
      baseline: baselineSnapshot(),
      head: headSnapshot({
        report: bytes([]),
        fileCoverage: { inventoryComplete: true, files: [] },
        processorCoverage: { inventoryComplete: true, blocks: [] },
        sourceBlocks: { inventoryComplete: true, files: [], blocks: [] },
      }),
    });

    expect(fileDeleted.status).toBe('compared');
    if (fileDeleted.status !== 'compared') return;
    expect(fileDeleted.coverageLosses).toEqual([]);
    expect(fileDeleted.sourceDeleted).toEqual([
      {
        path: 'src/Card.vue',
        blockId: 'script:setup',
        blockKind: 'script',
        reason: 'file_deleted',
        baselineProcessor: vueProcessorV1,
      },
      {
        path: 'src/Card.vue',
        blockId: 'template:default',
        blockKind: 'template',
        reason: 'file_deleted',
        baselineProcessor: vueProcessorV1,
      },
    ]);
  });

  it('keeps fatal parse failures separate from processor coverage losses', () => {
    const headParseFailure = compareFrameworkLintProcessorCoverage({
      baseline: baselineSnapshot(),
      head: headSnapshot({
        report: bytes([reportFile('src/Card.vue', [message(null, 14, { fatal: true })])]),
        processorCoverage: {
          inventoryComplete: true,
          blocks: [],
        },
      }),
    });

    expect(headParseFailure.status).toBe('incomplete');
    if (headParseFailure.status !== 'incomplete') return;
    expect(headParseFailure.coverageLosses).toEqual([]);
    expect(headParseFailure.parseErrors.head).toHaveLength(1);
    expect(headParseFailure.parseErrors.head[0]).toMatchObject({
      path: 'src/Card.vue',
      status: 'error',
      startLine: 14,
      change: 'changed_line',
    });
    expect(headParseFailure.indeterminate).toEqual([
      {
        path: 'src/Card.vue',
        blockId: 'script:setup',
        blockKind: 'script',
        reason: 'head_parse_error',
        baselineProcessor: vueProcessorV1,
        headProcessor: vueProcessorV1,
      },
      {
        path: 'src/Card.vue',
        blockId: 'template:default',
        blockKind: 'template',
        reason: 'head_parse_error',
        baselineProcessor: vueProcessorV1,
        headProcessor: vueProcessorV1,
      },
    ]);

    const baselineParseFailure = compareFrameworkLintProcessorCoverage({
      baseline: baselineSnapshot({
        report: bytes([reportFile('src/Card.vue', [message(null, 5, { fatal: true })])]),
      }),
      head: headSnapshot({
        processorCoverage: { inventoryComplete: true, blocks: [] },
      }),
    });

    expect(baselineParseFailure.status).toBe('incomplete');
    if (baselineParseFailure.status !== 'incomplete') return;
    expect(baselineParseFailure.coverageLosses).toEqual([]);
    expect(baselineParseFailure.parseErrors.baseline).toHaveLength(1);
    expect(baselineParseFailure.indeterminate.map((item) => item.reason)).toEqual([
      'baseline_parse_error',
      'baseline_parse_error',
    ]);
  });

  it('isolates parse failure in one file while still detecting real coverage loss in another', () => {
    const multiChanged = [
      { path: 'src/Broken.vue', lines: [{ start: 1, end: 5 }] },
      { path: 'src/Healthy.vue', lines: [{ start: 1, end: 5 }] },
    ];
    const result = compareFrameworkLintProcessorCoverage({
      baseline: baselineSnapshot({
        changedFiles: multiChanged,
        report: bytes([reportFile('src/Broken.vue', []), reportFile('src/Healthy.vue', [])]),
        fileCoverage: {
          inventoryComplete: true,
          files: [
            { path: 'src/Broken.vue', status: 'completed', processor: vueProcessorV1 },
            { path: 'src/Healthy.vue', status: 'completed', processor: vueProcessorV1 },
          ],
        },
        processorCoverage: {
          inventoryComplete: true,
          blocks: [
            {
              path: 'src/Broken.vue',
              blockId: 'template:default',
              blockKind: 'template',
              processor: vueProcessorV1,
            },
            {
              path: 'src/Healthy.vue',
              blockId: 'template:default',
              blockKind: 'template',
              processor: vueProcessorV1,
            },
          ],
        },
      }),
      head: headSnapshot({
        changedFiles: multiChanged,
        report: bytes([
          reportFile('src/Broken.vue', [message(null, 3, { fatal: true })]),
          reportFile('src/Healthy.vue', []),
        ]),
        fileCoverage: {
          inventoryComplete: true,
          files: [
            { path: 'src/Broken.vue', status: 'completed', processor: vueProcessorV1 },
            { path: 'src/Healthy.vue', status: 'completed', processor: vueProcessorV2 },
          ],
        },
        processorCoverage: {
          inventoryComplete: true,
          blocks: [],
        },
        sourceBlocks: {
          inventoryComplete: true,
          files: ['src/Broken.vue', 'src/Healthy.vue'],
          blocks: [
            { path: 'src/Broken.vue', blockId: 'template:default', blockKind: 'template' },
            { path: 'src/Healthy.vue', blockId: 'template:default', blockKind: 'template' },
          ],
        },
      }),
    });

    expect(result.status).toBe('incomplete');
    if (result.status !== 'incomplete') return;
    expect(result.indeterminate).toHaveLength(1);
    expect(result.indeterminate[0]).toMatchObject({
      path: 'src/Broken.vue',
      reason: 'head_parse_error',
    });
    expect(result.coverageLosses).toEqual([
      {
        path: 'src/Healthy.vue',
        blockId: 'template:default',
        blockKind: 'template',
        baselineProcessor: vueProcessorV1,
        headProcessor: vueProcessorV2,
        change: 'changed_file',
      },
    ]);
  });

  it('refuses to claim coverage losses on partial reports, missing inventories, or skipped files', () => {
    const partialHeadProcessor = compareFrameworkLintProcessorCoverage({
      baseline: baselineSnapshot(),
      head: headSnapshot({
        processorCoverage: { inventoryComplete: false, blocks: [] },
      }),
    });
    expect(partialHeadProcessor.status).toBe('partial_report');
    if (partialHeadProcessor.status === 'partial_report') {
      expect(partialHeadProcessor.reasons).toEqual(['head_processor_coverage_incomplete']);
    }

    const partialMultiple = compareFrameworkLintProcessorCoverage({
      baseline: baselineSnapshot({
        fileCoverage: {
          inventoryComplete: false,
          files: [{ path: 'src/Card.vue', status: 'completed', processor: vueProcessorV1 }],
        },
        sourceBlocks: {
          inventoryComplete: false,
          files: ['src/Card.vue'],
          blocks: [],
        },
      }),
      head: headSnapshot({
        sourceBlocks: {
          inventoryComplete: false,
          files: ['src/Card.vue'],
          blocks: [],
        },
      }),
    });
    expect(partialMultiple.status).toBe('partial_report');
    if (partialMultiple.status === 'partial_report') {
      expect(partialMultiple.reasons).toEqual([
        'baseline_file_coverage_incomplete',
        'head_source_blocks_incomplete',
        'baseline_source_blocks_incomplete',
      ]);
    }

    expect(
      compareFrameworkLintProcessorCoverage({
        baseline: baselineSnapshot({ report: undefined }),
        head: headSnapshot(),
      }),
    ).toEqual({
      version: FRAMEWORK_PROCESSOR_COVERAGE_VERSION,
      status: 'missing_evidence',
      reason: 'baseline_report_missing',
    });

    expect(
      compareFrameworkLintProcessorCoverage({
        baseline: baselineSnapshot(),
        head: headSnapshot({ sourceBlocks: undefined }),
      }),
    ).toEqual({
      version: FRAMEWORK_PROCESSOR_COVERAGE_VERSION,
      status: 'missing_evidence',
      reason: 'head_source_blocks_missing',
    });

    const skippedHead = compareFrameworkLintProcessorCoverage({
      baseline: baselineSnapshot(),
      head: headSnapshot({
        fileCoverage: {
          inventoryComplete: true,
          files: [{ path: 'src/Card.vue', status: 'skipped', processor: vueProcessorV1 }],
        },
        processorCoverage: { inventoryComplete: true, blocks: [] },
      }),
    });
    expect(skippedHead.status).toBe('incomplete');
    if (skippedHead.status === 'incomplete') {
      expect(skippedHead.coverageLosses).toEqual([]);
      expect(skippedHead.indeterminate.map((item) => item.reason)).toEqual([
        'head_file_skipped',
        'head_file_skipped',
      ]);
    }

    const notMeasuredHead = compareFrameworkLintProcessorCoverage({
      baseline: baselineSnapshot(),
      head: headSnapshot({
        fileCoverage: {
          inventoryComplete: true,
          files: [{ path: 'src/Card.vue', status: 'not_measured' }],
        },
        processorCoverage: { inventoryComplete: true, blocks: [] },
      }),
    });
    expect(notMeasuredHead.status).toBe('incomplete');
    if (notMeasuredHead.status === 'incomplete') {
      expect(notMeasuredHead.coverageLosses).toEqual([]);
      expect(notMeasuredHead.indeterminate.map((item) => item.reason)).toEqual([
        'head_file_not_measured',
        'head_file_not_measured',
      ]);
    }

    const uncoveredHead = compareFrameworkLintProcessorCoverage({
      baseline: baselineSnapshot(),
      head: headSnapshot({
        fileCoverage: { inventoryComplete: true, files: [] },
        processorCoverage: { inventoryComplete: true, blocks: [] },
      }),
    });
    expect(uncoveredHead.status).toBe('incomplete');
    if (uncoveredHead.status === 'incomplete') {
      expect(uncoveredHead.coverageLosses).toEqual([]);
      expect(uncoveredHead.indeterminate.map((item) => item.reason)).toEqual([
        'head_file_not_covered',
        'head_file_not_covered',
      ]);
    }
  });

  it('keeps fork configuration platform-supplied and refuses untrusted fork execution', () => {
    const forkMismatch = compareFrameworkLintProcessorCoverage({
      baseline: baselineSnapshot(),
      head: headSnapshot({
        ruleSelection: {
          selection: {
            snapshot: { baseRepositoryId: '42', headRepositoryId: '43' },
            repositoryConfigRef: 'repo-v1',
            platformConfigRef: 'platform-v1',
          },
          inventory: [platformInventoryV1, repositoryInventoryV1],
          execution: { source: 'repository', configurationRef: 'repo-v1' },
        },
      }),
    });
    expect(forkMismatch).toEqual({
      version: FRAMEWORK_PROCESSOR_COVERAGE_VERSION,
      status: 'unavailable',
      side: 'head',
      reason: 'execution_mismatch',
    });

    const missingPlatformOnFork = compareFrameworkLintProcessorCoverage({
      baseline: baselineSnapshot(),
      head: headSnapshot({
        ruleSelection: {
          selection: {
            snapshot: { baseRepositoryId: '42', headRepositoryId: '43' },
            repositoryConfigRef: 'repo-v1',
          },
          inventory: [repositoryInventoryV1],
          execution: { source: 'repository', configurationRef: 'repo-v1' },
        },
      }),
    });
    expect(missingPlatformOnFork).toEqual({
      version: FRAMEWORK_PROCESSOR_COVERAGE_VERSION,
      status: 'unavailable',
      side: 'head',
      reason: 'platform_config_unavailable',
    });

    const unknownRepo = compareFrameworkLintProcessorCoverage({
      baseline: baselineSnapshot({
        ruleSelection: {
          selection: {
            snapshot: { baseRepositoryId: '42' },
            platformConfigRef: 'platform-v1',
          },
          inventory: [platformInventoryV1],
          execution: { source: 'platform', configurationRef: 'platform-v1' },
        },
      }),
      head: headSnapshot(),
    });
    expect(unknownRepo).toEqual({
      version: FRAMEWORK_PROCESSOR_COVERAGE_VERSION,
      status: 'unavailable',
      side: 'baseline',
      reason: 'repository_identity_unknown',
    });

    const sameRepoAllowed = compareFrameworkLintProcessorCoverage({
      baseline: baselineSnapshot({ ruleSelection: sameRepoRuleSelection() }),
      head: headSnapshot({ ruleSelection: sameRepoRuleSelection() }),
    });
    expect(sameRepoAllowed.status).toBe('compared');
    if (sameRepoAllowed.status === 'compared') {
      expect(sameRepoAllowed.configuration).toEqual({
        baseline: { source: 'repository', configurationRef: 'repo-v1' },
        head: { source: 'repository', configurationRef: 'repo-v1' },
      });
    }
  });

  it('respects the static_tool ceiling and existing Tier 0 provenance requirements', () => {
    for (const origin of ['caller_claimed', 'model_inferred'] as const) {
      const result = compareFrameworkLintProcessorCoverage({
        baseline: baselineSnapshot({ origin }),
        head: headSnapshot({ origin: 'executed' }),
      });
      expect(result.status).toBe('compared');
      if (result.status !== 'compared') return;
      expect(result.source).toBe('model');
      expect(result.evidenceLevel).toBe('model_inferred');
      expect(result.origin).toEqual({ baseline: origin, head: 'executed' });
    }

    for (const badProvenance of [
      { ...provenance, toolName: 'vitest' },
      { ...provenance, tier: 1 as const },
      { ...provenance, toolVersion: '' },
    ]) {
      expect(() =>
        compareFrameworkLintProcessorCoverage({
          baseline: baselineSnapshot({ provenance: badProvenance }),
          head: headSnapshot(),
        }),
      ).toThrow('invalid_provenance');
    }

    expect(() =>
      compareFrameworkLintProcessorCoverage({
        baseline: baselineSnapshot(),
        head: headSnapshot({
          report: bytes([
            { ...reportFile('src/Card.vue', [message('vue/no-unused-vars', 3)]), errorCount: 0 },
          ]),
        }),
      }),
    ).toThrow('invalid_json');
  });

  it('normalizes repositoryRoot paths, isolates extra fields, and rejects malformed inputs', () => {
    const root = '/workspace/app';
    const normalized = compareFrameworkLintProcessorCoverage({
      baseline: baselineSnapshot({
        repositoryRoot: root,
        report: bytes([reportFile(`${root}/src/Card.vue`, [])]),
        fileCoverage: {
          inventoryComplete: true,
          files: [{ path: `${root}/src/Card.vue`, status: 'completed', processor: vueProcessorV1 }],
        },
        processorCoverage: {
          inventoryComplete: true,
          blocks: [
            {
              path: './src/Card.vue',
              blockId: 'script:setup',
              blockKind: 'script',
              processor: {
                ...vueProcessorV1,
                secretConfig: 'do-not-leak',
              } as FrameworkProcessorIdentity,
            },
          ],
        },
      }),
      head: headSnapshot({
        repositoryRoot: root,
        report: bytes([reportFile(`${root}/src/Card.vue`, [])]),
        fileCoverage: {
          inventoryComplete: true,
          files: [{ path: `${root}/src/Card.vue`, status: 'completed', processor: vueProcessorV1 }],
        },
        processorCoverage: { inventoryComplete: true, blocks: [] },
        sourceBlocks: {
          inventoryComplete: true,
          files: [`${root}/src/Card.vue`],
          blocks: [
            {
              path: `${root}/src/Card.vue`,
              blockId: 'script:setup',
              blockKind: 'script',
            },
          ],
        },
      }),
    });

    expect(normalized.status).toBe('compared');
    if (normalized.status === 'compared') {
      expect(normalized.coverageLosses[0]?.path).toBe('src/Card.vue');
      expect(JSON.stringify(normalized)).not.toContain('do-not-leak');
    }

    const kindChanged = compareFrameworkLintProcessorCoverage({
      baseline: baselineSnapshot(),
      head: headSnapshot({
        processorCoverage: {
          inventoryComplete: true,
          blocks: [
            {
              path: 'src/Card.vue',
              blockId: 'script:setup',
              blockKind: 'script',
              processor: vueProcessorV1,
            },
          ],
        },
        sourceBlocks: {
          inventoryComplete: true,
          files: ['src/Card.vue'],
          blocks: [
            { path: 'src/Card.vue', blockId: 'script:setup', blockKind: 'script' },
            { path: 'src/Card.vue', blockId: 'template:default', blockKind: 'script' },
          ],
        },
      }),
    });
    expect(kindChanged.status).toBe('incomplete');
    if (kindChanged.status === 'incomplete') {
      expect(kindChanged.coverageLosses).toEqual([]);
      expect(kindChanged.indeterminate[0]?.reason).toBe('block_kind_changed');
    }

    expect(() =>
      compareFrameworkLintProcessorCoverage({
        baseline: baselineSnapshot(),
        head: headSnapshot({
          sourceBlocks: {
            inventoryComplete: true,
            files: ['../escape.vue'],
            blocks: [],
          },
        }),
      }),
    ).toThrow('invalid_input');

    expect(() =>
      compareFrameworkLintProcessorCoverage({
        baseline: baselineSnapshot(),
        head: headSnapshot({
          fileCoverage: {
            inventoryComplete: true,
            files: [{ path: 'src/Card.vue', status: 'skipped' }],
          },
        }),
      }),
    ).toThrow('invalid_input');

    expect(() =>
      compareFrameworkLintProcessorCoverage({
        baseline: baselineSnapshot(),
        head: headSnapshot({
          fileCoverage: {
            inventoryComplete: true,
            files: [{ path: 'src/Card.vue', status: 'completed', processor: vueProcessorV2 }],
          },
        }),
      }),
    ).toThrow('invalid_input');

    expect(() =>
      compareFrameworkLintProcessorCoverage({
        baseline: baselineSnapshot(),
        head: headSnapshot({
          sourceBlocks: {
            inventoryComplete: true,
            files: ['src/Card.vue'],
            blocks: [
              {
                path: 'src/Card.vue',
                blockId: 'script:setup',
                blockKind: 'script',
                startLine: 5,
              },
            ],
          },
        }),
      }),
    ).toThrow('invalid_input');

    expect(() =>
      compareFrameworkLintProcessorCoverage({
        baseline: baselineSnapshot(),
        head: headSnapshot({
          fileCoverage: {
            inventoryComplete: true,
            files: Array.from(
              { length: FRAMEWORK_PROCESSOR_COVERAGE_LIMITS.maxFiles + 1 },
              (_, index) => ({
                path: `src/File${index}.vue`,
                status: 'completed' as const,
              }),
            ),
          },
        }),
      }),
    ).toThrow('size_limit');

    expect(() =>
      compareFrameworkLintProcessorCoverage({
        baseline: baselineSnapshot(),
        head: headSnapshot({
          processorCoverage: {
            inventoryComplete: true,
            blocks: Array.from(
              { length: FRAMEWORK_PROCESSOR_COVERAGE_LIMITS.maxBlocks + 1 },
              (_, index) => ({
                path: 'src/Card.vue',
                blockId: `script:${index}`,
                blockKind: 'script' as const,
                processor: vueProcessorV1,
              }),
            ),
          },
        }),
      }),
    ).toThrow('size_limit');
  });
});
