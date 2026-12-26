import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AgentManifestV1Schema } from '../src/agent.js';
import { evaluateSpecialistFusion } from '../src/specialist-eligibility.js';

const directory = fileURLToPath(new URL('../../../schemas/specialists/', import.meta.url));
const manifests = readdirSync(directory)
  .filter((name) => /^agent-.*\.v1\.json$/.test(name))
  .map((name) =>
    AgentManifestV1Schema.parse(JSON.parse(readFileSync(`${directory}/${name}`, 'utf8'))),
  );
const projections = manifests.map(({ key, fusion }) => ({ key, ...fusion }));
const pair = [
  { key: 'clean-code', eligible: true, attribution: 'per-agent' },
  { key: 'doc-smith', eligible: true, attribution: 'per-agent' },
];

describe('specialist fusion eligibility', () => {
  it('documents the existing DataSteward fusion gate and its runtime inputs', () => {
    const doc = readFileSync(
      fileURLToPath(
        new URL('../../../docs/architecture/datasteward-manifest-example.md', import.meta.url),
      ),
      'utf8',
    ).replace(/\s+/g, ' ');
    expect(doc).toContain('[specialist eligibility](specialist-eligibility.md)');
    expect(doc).toContain('`evaluateSpecialistFusion`');
    expect(doc).toMatch(/trusted risk class/);
    expect(doc).toMatch(/complete mandatory.{0,20}list/);
    expect(doc).toMatch(/use the result/);
    expect(doc).not.toMatch(/future implementation must define and apply/);

    const candidates = projections.filter(({ key }) => ['data-steward', 'doc-smith'].includes(key));
    expect(candidates).toHaveLength(2);
    expect(evaluateSpecialistFusion(candidates, [], 'low').allowed).toBe(true);
    expect(evaluateSpecialistFusion(candidates, [], 'high').allowed).toBe(false);
    expect(evaluateSpecialistFusion(candidates, ['data-steward'], 'low').allowed).toBe(false);
  });

  it('checks every real manifest across risk and mandatory conditions', () => {
    expect(projections).toHaveLength(30);
    for (const agent of projections) {
      const other = pair.find(({ key }) => key !== agent.key)!;
      const candidate = [agent, other];
      expect(evaluateSpecialistFusion(candidate, [], 'low').allowed, agent.key).toBe(
        agent.eligible && agent.key !== 'ship-ready',
      );
      for (const risk of ['medium', 'high', 'unknown', undefined, null]) {
        expect(evaluateSpecialistFusion(candidate, [], risk).allowed, `${agent.key} ${risk}`).toBe(
          false,
        );
      }
      expect(evaluateSpecialistFusion(candidate, [agent.key], 'low').allowed, agent.key).toBe(
        false,
      );
    }
  });

  it('never fuses protected or deterministic specialists even with a forged eligible declaration', () => {
    for (const key of ['data-guard', 'threat-sentinel', 'trust-keeper', 'ship-ready']) {
      expect(evaluateSpecialistFusion([{ ...pair[0], key }, pair[1]], [], 'low').allowed).toBe(
        false,
      );
    }
  });

  it('returns detached immutable per-agent attribution', () => {
    const candidate = pair.map((entry) => ({ ...entry }));
    const result = evaluateSpecialistFusion(candidate, [], 'low');
    expect(result).toEqual({
      allowed: true,
      members: pair.map(({ key, attribution }) => ({ key, attribution })),
    });
    expect(Object.isFrozen(result)).toBe(true);
    if (!result.allowed) throw new Error('expected eligible group');
    expect(Object.isFrozen(result.members)).toBe(true);
    expect(result.members.every(Object.isFrozen)).toBe(true);
    candidate[0]!.key = 'other-agent';
    expect(result.members[0]!.key).toBe('clean-code');
  });

  it('fails closed on missing, malformed, duplicate and ambiguous input', () => {
    const invalid = [
      [undefined, [], 'low'],
      [pair, undefined, 'low'],
      [pair, ['doc-smith', 'doc-smith'], 'low'],
      [[pair[0], pair[0]], [], 'low'],
      [[pair[0], { ...pair[1], key: 'unknown-agent' }], [], 'low'],
      [[pair[0], { ...pair[1], eligible: 'true' }], [], 'low'],
      [[pair[0], { ...pair[1], attribution: 'shared' }], [], 'low'],
      [
        [
          pair[0],
          {
            get key() {
              throw new Error('getter');
            },
          },
        ],
        [],
        'low',
      ],
      [new Proxy(pair, {}), [], 'low'],
      [new Array(2), [], 'low'],
    ];
    for (const [candidates, mandatory, risk] of invalid) {
      expect(evaluateSpecialistFusion(candidates, mandatory, risk)).toEqual({ allowed: false });
    }
  });
});
