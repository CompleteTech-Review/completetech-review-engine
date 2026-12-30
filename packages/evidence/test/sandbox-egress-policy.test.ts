import { describe, expect, it, vi } from 'vitest';
import {
  evaluateSandboxEgress,
  type SandboxEgressAuditRecord,
  type SandboxEgressPolicy,
} from '../src/sandbox-egress-policy.js';

const policy: SandboxEgressPolicy = {
  revision: 'policy-7',
  destinations: [
    { purpose: 'vulnerability-database', origin: 'https://vuln.example.test' },
    { purpose: 'package-metadata', origin: 'https://packages.example.test:8443' },
    { purpose: 'pricing', origin: 'https://prices.example.test' },
  ],
};
const record = vi.fn(async (_entry: SandboxEgressAuditRecord) => {});
const decide = (destination: string, purpose: string, overrides: object = {}) =>
  evaluateSandboxEgress(
    {
      runId: 'run-123',
      policy,
      destination,
      purpose,
      ...overrides,
    } as never,
    { record },
  );

describe('sandbox egress policy contract', () => {
  it('allows only an exact origin and matching purpose', async () => {
    await expect(
      decide('https://packages.example.test:8443/index.json', 'package-metadata'),
    ).resolves.toMatchObject({ allowed: true, runId: 'run-123', policyRevision: 'policy-7' });
    await expect(
      decide('https://packages.example.test/index.json', 'package-metadata'),
    ).resolves.toMatchObject({ allowed: false });
    await expect(decide('https://packages.example.test:8443/', 'pricing')).resolves.toMatchObject({
      allowed: false,
    });
  });

  it('rejects lookalikes, credentials, non-HTTPS and malformed destinations', async () => {
    for (const destination of [
      'https://vuln.example.test.attacker.test/',
      'https://vuln.example.test@attacker.test/',
      'http://vuln.example.test/',
      'not a url',
    ])
      await expect(decide(destination, 'vulnerability-database')).resolves.toMatchObject({
        allowed: false,
      });
  });

  it('denies unknown purposes and evaluates every proposed redirect independently', async () => {
    await expect(decide('https://vuln.example.test/a', 'unknown')).resolves.toMatchObject({
      allowed: false,
    });
    await expect(
      decide('https://attacker.example.test/redirected', 'vulnerability-database'),
    ).resolves.toMatchObject({ allowed: false });
  });

  it('denies incomplete, malformed, duplicate, or ambiguous policies by default', async () => {
    const variants = [
      { ...policy, destinations: policy.destinations.slice(0, 2) },
      { ...policy, revision: '' },
      {
        ...policy,
        destinations: [...policy.destinations, policy.destinations[0]!],
      },
      {
        ...policy,
        destinations: policy.destinations.map((entry, i) =>
          i === 1 ? { ...entry, origin: 'https://prices.example.test' } : entry,
        ),
      },
      { ...policy, destinations: [{ purpose: 'pricing', origin: 'http://prices.example.test' }] },
    ];
    for (const invalidPolicy of variants)
      await expect(
        evaluateSandboxEgress(
          {
            runId: 'run-123',
            policy: invalidPolicy as never,
            destination: policy.destinations[0]!.origin,
            purpose: 'vulnerability-database',
          },
          { record },
        ),
      ).resolves.toMatchObject({ allowed: false });
  });

  it('binds the result and denial record to the supplied run and revision', async () => {
    record.mockClear();
    const result = await decide('https://elsewhere.example.test/path?token=secret', 'pricing');
    expect(result).toMatchObject({ allowed: false, runId: 'run-123', policyRevision: 'policy-7' });
    expect(record).toHaveBeenCalledOnce();
    expect(record.mock.calls[0]![0]).toMatchObject({
      runId: 'run-123',
      policyRevision: 'policy-7',
      reason: 'destination-not-allowed',
    });
  });

  it('keeps policy revisions distinct and does not audit an allowed request', async () => {
    record.mockClear();
    const revisedPolicy = { ...policy, revision: 'policy-8' };
    const result = await evaluateSandboxEgress(
      {
        runId: 'run-456',
        policy: revisedPolicy,
        destination: 'https://vuln.example.test/advisories',
        purpose: 'vulnerability-database',
      },
      { record },
    );
    expect(result).toEqual({ allowed: true, runId: 'run-456', policyRevision: 'policy-8' });
    expect(record).not.toHaveBeenCalled();
  });

  it('writes bounded audit data without query, credentials, fragment, or body material', async () => {
    record.mockClear();
    await evaluateSandboxEgress(
      {
        runId: 'run-123',
        policy,
        destination: 'https://user:password@elsewhere.example.test/private?secret=query#fragment',
        purpose: 'pricing',
        requestBody: 'sensitive-body',
      } as never,
      { record },
    );
    const encoded = JSON.stringify(record.mock.calls[0]![0]);
    for (const secret of ['password', 'private', 'query', 'fragment', 'sensitive-body'])
      expect(encoded).not.toContain(secret);
    expect(encoded.length).toBeLessThan(1024);
  });

  it('keeps denial when the injected audit recorder fails', async () => {
    const failing = {
      record: vi.fn(async () => {
        throw new Error('audit unavailable');
      }),
    };
    await expect(
      evaluateSandboxEgress(
        {
          runId: 'run-123',
          policy,
          destination: 'https://elsewhere.example.test',
          purpose: 'pricing',
        },
        failing,
      ),
    ).resolves.toMatchObject({ allowed: false });
    expect(failing.record).toHaveBeenCalledOnce();
  });
});
