import type { MadgeImportSnapshot } from './madge-import-graph.js';

export const MERMAID_IMPORT_DIAGRAM_MAX_MODULES = 1000;
export const MERMAID_IMPORT_DIAGRAM_MAX_EDGES = 10000;
export const MERMAID_IMPORT_DIAGRAM_MAX_BYTES = 131072;

export interface MermaidImportDiagram {
  readonly diagram: string;
  readonly revision: string;
  readonly toolVersion: string;
  readonly source: 'static_tool';
  readonly moduleCount: number;
  readonly edgeCount: number;
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function validText(value: unknown, limit: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= limit &&
    value.trim() === value &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function validModule(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

/**
 * Projects a normalized Madge import snapshot into a bounded, deterministic
 * Mermaid flowchart text representation. It does not render HTML, run tools,
 * perform I/O, or alter evidence levels.
 */
export function projectMermaidImportDiagram(snapshot: MadgeImportSnapshot): MermaidImportDiagram {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    snapshot.source !== 'static_tool' ||
    !validText(snapshot.toolVersion, 128) ||
    !/^[A-Za-z0-9][A-Za-z0-9@.+_-]*$/.test(snapshot.toolVersion) ||
    typeof snapshot.revision !== 'string' ||
    !/^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/.test(snapshot.revision) ||
    !Array.isArray(snapshot.modules) ||
    snapshot.modules.length > MERMAID_IMPORT_DIAGRAM_MAX_MODULES
  ) {
    throw new Error('invalid Mermaid import diagram');
  }

  const importsByModule = new Map<string, string[]>();
  let rawEdgeCount = 0;

  for (const record of snapshot.modules) {
    if (
      !record ||
      typeof record !== 'object' ||
      Array.isArray(record) ||
      !validModule(record.module) ||
      !Array.isArray(record.imports) ||
      importsByModule.has(record.module)
    ) {
      throw new Error('invalid Mermaid import diagram');
    }
    rawEdgeCount += record.imports.length;
    if (rawEdgeCount > MERMAID_IMPORT_DIAGRAM_MAX_EDGES) {
      throw new Error('invalid Mermaid import diagram');
    }
    const targets = new Set<string>();
    for (let index = 0; index < record.imports.length; index++) {
      const target: unknown = record.imports[index];
      if (!validModule(target)) {
        throw new Error('invalid Mermaid import diagram');
      }
      targets.add(target);
    }
    importsByModule.set(record.module, [...targets].sort(compareCodeUnits));
  }

  for (const targets of importsByModule.values()) {
    for (const target of targets) {
      if (!importsByModule.has(target)) {
        throw new Error('dangling edge in Mermaid import diagram');
      }
    }
  }

  const sortedModules = [...importsByModule.keys()].sort(compareCodeUnits);
  const idByModule = new Map<string, string>();
  const lines: string[] = ['flowchart LR'];

  sortedModules.forEach((moduleName, index) => {
    const id = `m${index}`;
    idByModule.set(moduleName, id);
    lines.push(`  ${id}["${moduleName}"]`);
  });

  let edgeCount = 0;
  for (const moduleName of sortedModules) {
    const fromId = idByModule.get(moduleName)!;
    const targets = importsByModule.get(moduleName)!;
    for (const target of targets) {
      const toId = idByModule.get(target)!;
      lines.push(`  ${fromId} --> ${toId}`);
      edgeCount++;
    }
  }

  const diagram = lines.join('\n');
  if (Buffer.byteLength(diagram, 'utf8') > MERMAID_IMPORT_DIAGRAM_MAX_BYTES) {
    throw new Error('Mermaid import diagram exceeds size limit');
  }

  return {
    diagram,
    revision: snapshot.revision,
    toolVersion: snapshot.toolVersion,
    source: 'static_tool',
    moduleCount: sortedModules.length,
    edgeCount,
  };
}
