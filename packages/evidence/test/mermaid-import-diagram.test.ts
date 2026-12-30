import { describe, expect, it } from 'vitest';
import { normalizeMadgeImportGraph, type MadgeImportSnapshot } from '../src/madge-import-graph.js';
import {
  MERMAID_IMPORT_DIAGRAM_MAX_BYTES,
  projectMermaidImportDiagram,
} from '../src/mermaid-import-diagram.js';

const revision = 'a'.repeat(40);
const snapshot = (adjacency: Record<string, string[]>) =>
  normalizeMadgeImportGraph({
    adjacency,
    toolVersion: 'madge@8.0.0',
    revision,
    complete: true,
  });

describe('Mermaid import diagram projection', () => {
  it('projects a cycle, self import, duplicate edges, isolated module, and provenance', () => {
    const input = snapshot({
      'src/isolated.ts': [],
      'src/two/b.ts': ['src/one/a.ts'],
      'src/one/a.ts': ['src/two/b.ts', 'src/two/b.ts'],
      'src/self.ts': ['src/self.ts', 'src/self.ts'],
    });

    const result = projectMermaidImportDiagram(input);

    expect(result).toEqual({
      diagram: [
        'flowchart LR',
        '  m0["src/isolated.ts"]',
        '  m1["src/one/a.ts"]',
        '  m2["src/self.ts"]',
        '  m3["src/two/b.ts"]',
        '  m1 --> m3',
        '  m2 --> m2',
        '  m3 --> m1',
      ].join('\n'),
      revision,
      toolVersion: 'madge@8.0.0',
      source: 'static_tool',
      moduleCount: 4,
      edgeCount: 3,
    });
  });

  it('produces identical output regardless of input module and import ordering', () => {
    const first: MadgeImportSnapshot = {
      revision,
      toolVersion: 'madge@8.0.0',
      source: 'static_tool',
      modules: [
        { module: 'src/c.ts', imports: ['src/b.ts', 'src/a.ts'] },
        { module: 'src/a.ts', imports: ['src/c.ts', 'src/b.ts'] },
        { module: 'src/b.ts', imports: [] },
      ],
    };
    const second: MadgeImportSnapshot = {
      revision,
      toolVersion: 'madge@8.0.0',
      source: 'static_tool',
      modules: [
        { module: 'src/b.ts', imports: [] },
        { module: 'src/a.ts', imports: ['src/b.ts', 'src/c.ts', 'src/b.ts'] },
        { module: 'src/c.ts', imports: ['src/a.ts', 'src/b.ts'] },
      ],
    };

    expect(projectMermaidImportDiagram(first)).toEqual(projectMermaidImportDiagram(second));
  });

  it('keeps distinct modules with the same basename separate with independent identifiers', () => {
    const input = snapshot({
      'packages/api/index.ts': ['packages/core/index.ts'],
      'packages/web/index.ts': ['packages/core/index.ts'],
      'packages/core/index.ts': [],
    });

    const result = projectMermaidImportDiagram(input);

    expect(result.diagram).toBe(
      [
        'flowchart LR',
        '  m0["packages/api/index.ts"]',
        '  m1["packages/core/index.ts"]',
        '  m2["packages/web/index.ts"]',
        '  m0 --> m1',
        '  m2 --> m1',
      ].join('\n'),
    );
    expect(result.moduleCount).toBe(3);
    expect(result.edgeCount).toBe(2);
  });

  it('quotes Mermaid reserved words and safe punctuation without changing graph structure', () => {
    const input = snapshot({
      end: ['subgraph'],
      subgraph: ['flowchart'],
      flowchart: ['@scope/pkg-one_two.v1.ts'],
      '@scope/pkg-one_two.v1.ts': [],
    });

    const result = projectMermaidImportDiagram(input);

    expect(result.diagram).toBe(
      [
        'flowchart LR',
        '  m0["@scope/pkg-one_two.v1.ts"]',
        '  m1["end"]',
        '  m2["flowchart"]',
        '  m3["subgraph"]',
        '  m1 --> m3',
        '  m2 --> m0',
        '  m3 --> m2',
      ].join('\n'),
    );
  });

  it('rejects dangling edges, duplicate modules, and invalid evidence source', () => {
    expect(() =>
      projectMermaidImportDiagram({
        revision,
        toolVersion: 'madge@8.0.0',
        source: 'static_tool',
        modules: [{ module: 'src/a.ts', imports: ['src/missing.ts'] }],
      }),
    ).toThrow('dangling edge in Mermaid import diagram');

    expect(() =>
      projectMermaidImportDiagram({
        revision,
        toolVersion: 'madge@8.0.0',
        source: 'static_tool',
        modules: [
          { module: 'src/a.ts', imports: [] },
          { module: 'src/a.ts', imports: [] },
        ],
      }),
    ).toThrow('invalid Mermaid import diagram');

    expect(() =>
      projectMermaidImportDiagram({
        revision,
        toolVersion: 'madge@8.0.0',
        source: 'ci_gate' as unknown as 'static_tool',
        modules: [],
      }),
    ).toThrow('invalid Mermaid import diagram');
  });

  it('rejects invalid labels, punctuation, control characters, and HTML fragments', () => {
    for (const label of [
      '',
      '../escape.ts',
      '/absolute.ts',
      'src/a"b.ts',
      'src/a\\b.ts',
      'src/a;click.ts',
      'src/a\nb.ts',
      'src/a<b>.ts',
      'src/a b.ts',
      'src/a[x].ts',
      'a'.repeat(513),
    ]) {
      expect(() =>
        projectMermaidImportDiagram({
          revision,
          toolVersion: 'madge@8.0.0',
          source: 'static_tool',
          modules: [{ module: label, imports: [] }],
        }),
      ).toThrow('invalid Mermaid import diagram');
    }
  });

  it('rejects invalid provenance metadata and inputs exceeding module or edge limits', () => {
    expect(() =>
      projectMermaidImportDiagram({
        revision: 'short',
        toolVersion: 'madge@8.0.0',
        source: 'static_tool',
        modules: [],
      }),
    ).toThrow('invalid Mermaid import diagram');

    expect(() =>
      projectMermaidImportDiagram({
        revision,
        toolVersion: '',
        source: 'static_tool',
        modules: [],
      }),
    ).toThrow('invalid Mermaid import diagram');

    expect(() =>
      projectMermaidImportDiagram({
        revision,
        toolVersion: 'madge@8.0.0',
        source: 'static_tool',
        modules: Array.from({ length: 1001 }, (_, index) => ({
          module: `m${index}`,
          imports: [],
        })),
      }),
    ).toThrow('invalid Mermaid import diagram');

    expect(() =>
      projectMermaidImportDiagram({
        revision,
        toolVersion: 'madge@8.0.0',
        source: 'static_tool',
        modules: [{ module: 'src/a.ts', imports: Array(10001).fill('src/a.ts') }],
      }),
    ).toThrow('invalid Mermaid import diagram');
  });

  it('rejects output beyond the documented byte limit', () => {
    const padding = 'a'.repeat(500);
    const count = Math.ceil(MERMAID_IMPORT_DIAGRAM_MAX_BYTES / 500) + 1;
    const modules = Array.from({ length: count }, (_, index) => ({
      module: `${padding}_${index}.ts`,
      imports: [],
    }));

    expect(() =>
      projectMermaidImportDiagram({
        revision,
        toolVersion: 'madge@8.0.0',
        source: 'static_tool',
        modules,
      }),
    ).toThrow('Mermaid import diagram exceeds size limit');
  });

  it('handles an empty snapshot cleanly', () => {
    expect(projectMermaidImportDiagram(snapshot({}))).toEqual({
      diagram: 'flowchart LR',
      revision,
      toolVersion: 'madge@8.0.0',
      source: 'static_tool',
      moduleCount: 0,
      edgeCount: 0,
    });
  });

  it('does not mutate the caller snapshot', () => {
    const input: MadgeImportSnapshot = {
      revision,
      toolVersion: 'madge@8.0.0',
      source: 'static_tool',
      modules: [
        { module: 'src/b.ts', imports: ['src/a.ts', 'src/a.ts'] },
        { module: 'src/a.ts', imports: [] },
      ],
    };
    const before = structuredClone(input);

    projectMermaidImportDiagram(input);

    expect(input).toEqual(before);
  });
});
