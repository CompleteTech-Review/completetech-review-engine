#!/usr/bin/env node
/**
 * Validates the approved planning manifest and the view registry.
 *
 * Checks structure (schema), cross-references and acyclicity of
 * `planning/manifest.yaml` and `planning/views.yaml`. The manifest is the
 * approved program plan (see docs/governance/manifest-change-control.md): CI
 * runs this script so a malformed manifest cannot merge, while judgement about
 * content stays with the owner review that every manifest change requires.
 *
 * Usage:
 *   node scripts/validate-manifest.mjs [path]
 *
 * `path` is optional. It may be a directory holding `manifest.yaml` and
 * `views.yaml`, or a `manifest.yaml` file (the view registry is then read from
 * the same directory). It defaults to `planning/` at the repository root, so
 * a copy of the planning files can be checked without touching the originals.
 *
 * Exit status is 0 only when every check passes.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const LEVELS = new Set(['Program', 'Epic', 'Feature', 'Task', 'Spike']);
// The value half allows dots so taxonomy labels such as "source:spec-v1.2" pass.
const LABEL_PATTERN = /^[a-z-]+:[a-z0-9.-]+$/;
const VERSION_PATTERN = /^v\d+$/;
const MAX_REPORTED_ERRORS = 20;
const MAX_REPORTED_CYCLES = 10;

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');

/** Resolve the manifest and view-registry paths from an optional CLI argument. */
function resolvePlanningPaths(argvPath) {
  if (argvPath === undefined) {
    const manifest = path.join(repoRoot, 'planning', 'manifest.yaml');
    return { manifest, views: path.join(path.dirname(manifest), 'views.yaml') };
  }
  const absolute = path.resolve(process.cwd(), argvPath);
  if (path.basename(absolute).toLowerCase() === 'manifest.yaml') {
    return { manifest: absolute, views: path.join(path.dirname(absolute), 'views.yaml') };
  }
  return {
    manifest: path.join(absolute, 'manifest.yaml'),
    views: path.join(absolute, 'views.yaml'),
  };
}

/** Read and parse a YAML file, raising an error that names the file. */
function loadYaml(filePath) {
  let source;
  try {
    source = readFileSync(filePath, 'utf8');
  } catch (error) {
    throw new Error(`cannot read ${filePath}: ${error.message}`);
  }
  try {
    return parse(source);
  } catch (error) {
    throw new Error(`cannot parse ${filePath}: ${error.message}`);
  }
}

/** A stable name for an item in messages, even when the item itself is broken. */
function describeItem(item, index) {
  if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
    if (typeof item.key === 'string' && item.key.trim() !== '') return `item "${item.key}"`;
  }
  return `items[${index}]`;
}

/**
 * Detect cycles in a graph given as node keys plus a callback returning each
 * node's successors (successors that are absent from `nodes` are ignored; the
 * reference checks report them separately). Returns cycles as key paths that
 * end where they begin, e.g. ["A", "B", "A"].
 */
function detectCycles(nodes, successorsOf) {
  const state = new Map(); // key -> 'visiting' | 'done'
  const path = [];
  const cycles = [];

  const visit = (node) => {
    state.set(node, 'visiting');
    path.push(node);
    for (const next of successorsOf(node)) {
      if (!nodes.has(next)) continue;
      const nextState = state.get(next);
      if (nextState === 'visiting') {
        cycles.push([...path.slice(path.indexOf(next)), next]);
      } else if (nextState === undefined) {
        visit(next);
      }
    }
    path.pop();
    state.set(node, 'done');
  };

  for (const node of nodes) {
    if (!state.has(node)) visit(node);
  }
  return cycles;
}

/** Format cycles for an error message, collapsing duplicates and capping the list. */
function formatCycles(cycles) {
  const seen = new Set();
  const unique = [];
  for (const cycle of cycles) {
    const signature = cycle.join(' -> ');
    if (!seen.has(signature)) {
      seen.add(signature);
      unique.push(signature);
    }
  }
  const shown = unique.slice(0, MAX_REPORTED_CYCLES).map((cycle) => `    ${cycle}`);
  if (unique.length > MAX_REPORTED_CYCLES) {
    shown.push(`    ... and ${unique.length - MAX_REPORTED_CYCLES} more cycle(s)`);
  }
  return shown.join('\n');
}

/**
 * Validate planning/manifest.yaml. Returns the list of error messages plus the
 * item and milestone counts used in the summary line.
 */
function validateManifest(doc, manifestPath) {
  const errors = [];
  const where = manifestPath;

  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
    return { errors: [`${where}: top level must be a mapping`], itemCount: 0, milestoneCount: 0 };
  }

  for (const section of ['manifest', 'defaults', 'taxonomy', 'items']) {
    if (doc[section] === undefined || doc[section] === null) {
      errors.push(`${where}: top-level "${section}" section is missing`);
    }
  }

  // Milestones sit at the top level or under taxonomy (their current home).
  const milestones = doc.milestones ?? doc.taxonomy?.milestones;
  if (!Array.isArray(milestones) || milestones.length === 0) {
    errors.push(
      `${where}: milestones are missing; expected a top-level "milestones" list or "taxonomy.milestones"`,
    );
  }

  const meta = doc.manifest;
  if (meta !== undefined && meta !== null) {
    if (typeof meta !== 'object' || Array.isArray(meta)) {
      errors.push(`${where}: "manifest" must be a mapping`);
    } else {
      const version = meta.version;
      if (typeof version !== 'string' || !VERSION_PATTERN.test(version)) {
        errors.push(
          `${where}: manifest.version must match ${VERSION_PATTERN} (got ${JSON.stringify(version ?? null)})`,
        );
      }
    }
  }

  const items = doc.items;
  if (items !== undefined && items !== null && !Array.isArray(items)) {
    errors.push(`${where}: top-level "items" must be a list`);
  }
  if (!Array.isArray(items)) {
    return {
      errors,
      itemCount: 0,
      milestoneCount: Array.isArray(milestones) ? milestones.length : 0,
    };
  }

  // Milestone keys, with duplicates flagged: they are what item.milestone names.
  const milestoneKeys = new Set();
  const milestoneKeyOwners = new Map();
  for (const [index, milestone] of (milestones ?? []).entries()) {
    if (milestone === null || typeof milestone !== 'object' || Array.isArray(milestone)) {
      errors.push(`${where}: milestones[${index}] is not a mapping`);
      continue;
    }
    if (typeof milestone.key !== 'string' || milestone.key.trim() === '') {
      errors.push(`${where}: milestones[${index}] is missing "key"`);
      continue;
    }
    if (milestoneKeys.has(milestone.key)) {
      errors.push(
        `${where}: duplicate milestone key "${milestone.key}" (milestones[${milestoneKeyOwners.get(milestone.key)}] and milestones[${index}])`,
      );
    } else {
      milestoneKeys.add(milestone.key);
      milestoneKeyOwners.set(milestone.key, index);
    }
  }

  // Per-item schema checks.
  const keyOwners = new Map();
  for (const [index, item] of items.entries()) {
    const label = describeItem(item, index);
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      errors.push(`${where}: ${label} is not a mapping`);
      continue;
    }
    for (const field of ['key', 'level', 'title']) {
      const value = item[field];
      if (typeof value !== 'string' || value.trim() === '') {
        errors.push(`${where}: ${label} is missing "${field}"`);
      }
    }
    if (typeof item.key === 'string' && item.key.trim() !== '') {
      if (keyOwners.has(item.key)) {
        errors.push(
          `${where}: duplicate item key "${item.key}" (items[${keyOwners.get(item.key)}] and items[${index}])`,
        );
      } else {
        keyOwners.set(item.key, index);
      }
    }
    if (typeof item.level === 'string' && !LEVELS.has(item.level)) {
      errors.push(
        `${where}: ${label} has level ${JSON.stringify(item.level)}; expected one of ${[...LEVELS].join(', ')}`,
      );
    }
    if (item.labels !== undefined && item.labels !== null) {
      if (!Array.isArray(item.labels)) {
        errors.push(`${where}: ${label} "labels" must be a list`);
      } else {
        for (const [labelIndex, tag] of item.labels.entries()) {
          if (typeof tag !== 'string' || !LABEL_PATTERN.test(tag)) {
            errors.push(
              `${where}: ${label} has label ${JSON.stringify(tag ?? null)} at labels[${labelIndex}]; expected ${LABEL_PATTERN}`,
            );
          }
        }
      }
    }
  }

  // Cross-reference checks: parent, blocked_by and milestone must name known keys.
  const parentEdges = new Map();
  const blockedByEdges = new Map();
  for (const [index, item] of items.entries()) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
    const label = describeItem(item, index);

    if (item.parent !== undefined && item.parent !== null) {
      if (typeof item.parent !== 'string' || !keyOwners.has(item.parent)) {
        errors.push(
          `${where}: ${label} references unknown parent ${JSON.stringify(item.parent ?? null)}`,
        );
      }
    }
    if (item.blocked_by !== undefined && item.blocked_by !== null) {
      if (!Array.isArray(item.blocked_by)) {
        errors.push(`${where}: ${label} "blocked_by" must be a list`);
      } else {
        for (const [blockedIndex, blocker] of item.blocked_by.entries()) {
          if (typeof blocker !== 'string' || !keyOwners.has(blocker)) {
            errors.push(
              `${where}: ${label} blocked_by[${blockedIndex}] references unknown item ${JSON.stringify(blocker ?? null)}`,
            );
          }
        }
      }
    }
    if (item.milestone !== undefined && item.milestone !== null) {
      if (typeof item.milestone !== 'string' || !milestoneKeys.has(item.milestone)) {
        errors.push(
          `${where}: ${label} references unknown milestone ${JSON.stringify(item.milestone ?? null)}`,
        );
      }
    }

    parentEdges.set(
      item.key,
      typeof item.parent === 'string' && keyOwners.has(item.parent) ? item.parent : null,
    );
    blockedByEdges.set(
      item.key,
      Array.isArray(item.blocked_by)
        ? item.blocked_by.filter((b) => typeof b === 'string' && keyOwners.has(b))
        : [],
    );
  }

  const knownKeys = new Set(
    items
      .filter((item) => item !== null && typeof item === 'object' && !Array.isArray(item))
      .map((item) => item.key)
      .filter((key) => typeof key === 'string' && key.trim() !== ''),
  );

  const parentCycles = detectCycles(knownKeys, (key) => {
    const parent = parentEdges.get(key);
    return parent === null || parent === undefined ? [] : [parent];
  });
  if (parentCycles.length > 0) {
    errors.push(
      `${where}: parent cycle detected (an item is its own ancestor):\n${formatCycles(parentCycles)}`,
    );
  }

  const blockedByCycles = detectCycles(knownKeys, (key) => blockedByEdges.get(key) ?? []);
  if (blockedByCycles.length > 0) {
    errors.push(`${where}: blocked_by cycle detected:\n${formatCycles(blockedByCycles)}`);
  }

  return { errors, itemCount: items.length, milestoneCount: milestoneKeys.size };
}

/** Validate planning/views.yaml. Returns error messages and the view count. */
function validateViews(doc, viewsPath) {
  const errors = [];
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
    return { errors: [`${viewsPath}: top level must be a mapping`], viewCount: 0 };
  }
  const views = doc.views;
  if (!Array.isArray(views)) {
    return { errors: [`${viewsPath}: top-level "views" must be a list`], viewCount: 0 };
  }

  const nameOwners = new Map();
  for (const [index, view] of views.entries()) {
    const isMapping = view !== null && typeof view === 'object' && !Array.isArray(view);
    const label =
      isMapping && typeof view.name === 'string' && view.name.trim() !== ''
        ? `view "${view.name}"`
        : `views[${index}]`;
    if (!isMapping) {
      errors.push(`${viewsPath}: ${label} is not a mapping`);
      continue;
    }
    if (typeof view.name !== 'string' || view.name.trim() === '') {
      errors.push(`${viewsPath}: ${label} is missing "name"`);
    } else if (nameOwners.has(view.name)) {
      errors.push(
        `${viewsPath}: duplicate view name "${view.name}" (views[${nameOwners.get(view.name)}] and views[${index}])`,
      );
    } else {
      nameOwners.set(view.name, index);
    }
    // group_by (and vertical_group_by, its board-layout counterpart) must be a
    // non-empty string when present; views may omit them.
    for (const field of ['group_by', 'vertical_group_by']) {
      const value = view[field];
      if (
        value !== undefined &&
        value !== null &&
        (typeof value !== 'string' || value.trim() === '')
      ) {
        errors.push(`${viewsPath}: ${label} "${field}" must be a non-empty string`);
      }
    }
    const visibleFields = view.visible_fields;
    if (visibleFields !== undefined && visibleFields !== null) {
      if (!Array.isArray(visibleFields)) {
        errors.push(`${viewsPath}: ${label} "visible_fields" must be a list`);
      } else {
        for (const [fieldIndex, field] of visibleFields.entries()) {
          if (typeof field !== 'string' || field.trim() === '') {
            errors.push(
              `${viewsPath}: ${label} visible_fields[${fieldIndex}] must be a non-empty string (got ${JSON.stringify(field ?? null)})`,
            );
          }
        }
      }
    }
  }

  return { errors, viewCount: views.length };
}

function main() {
  if (process.argv.slice(2).some((arg) => arg === '--help' || arg === '-h')) {
    console.info('Usage: node scripts/validate-manifest.mjs [dir-or-manifest.yaml]');
    process.exit(0);
  }

  const paths = resolvePlanningPaths(process.argv[2]);

  let manifestDoc;
  try {
    manifestDoc = loadYaml(paths.manifest);
  } catch (error) {
    console.error(`manifest validation failed: ${error.message}`);
    process.exit(1);
  }

  let viewsDoc;
  try {
    viewsDoc = loadYaml(paths.views);
  } catch (error) {
    console.error(`manifest validation failed: ${error.message}`);
    process.exit(1);
  }

  const manifestResult = validateManifest(manifestDoc, paths.manifest);
  const viewsResult = validateViews(viewsDoc, paths.views);
  const errors = [...manifestResult.errors, ...viewsResult.errors];

  if (errors.length > 0) {
    console.error(`manifest validation failed with ${errors.length} error(s):`);
    for (const message of errors.slice(0, MAX_REPORTED_ERRORS)) {
      console.error(`  - ${message}`);
    }
    if (errors.length > MAX_REPORTED_ERRORS) {
      console.error(`  ... and ${errors.length - MAX_REPORTED_ERRORS} more`);
    }
    process.exit(1);
  }

  console.info(
    `manifest ok: ${manifestResult.itemCount} items, ${manifestResult.milestoneCount} milestones, ${viewsResult.viewCount} views, no cycles`,
  );
}

main();
