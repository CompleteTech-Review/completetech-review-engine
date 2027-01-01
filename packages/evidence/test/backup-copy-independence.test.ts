import { describe, expect, it } from 'vitest';
import {
  reviewBackupCopyIndependence,
  type BackupCopyIndependenceInput,
  type BackupCopyPlacement,
} from '../src/backup-copy-independence.js';

const placement = (
  copyId: string,
  destinationId: string,
  domainId: string | undefined,
  backupSetId = 'set-1',
  domainScope = 'region',
): BackupCopyPlacement => ({
  backupSetId,
  copyId,
  destinationId,
  domainScope,
  ...(domainId === undefined ? {} : { domainId }),
});

const input = (
  overrides: Partial<BackupCopyIndependenceInput> = {},
): BackupCopyIndependenceInput => ({
  domainScope: 'region',
  minimumIndependentDomains: 2,
  before: {
    inventoryComplete: true,
    placements: [placement('copy-a', 'dest-a', 'west'), placement('copy-b', 'dest-b', 'east')],
  },
  after: {
    inventoryComplete: true,
    placements: [placement('copy-a', 'dest-a', 'west'), placement('copy-b', 'dest-b', 'west')],
  },
  ...overrides,
});

describe('reviewBackupCopyIndependence', () => {
  it('reports two different destinations collapsing into one domain and names shared copies', () => {
    const report = reviewBackupCopyIndependence(input());
    expect(report.assessments[0]).toMatchObject({
      status: 'decreased-below-minimum',
      beforeDomainCount: 2,
      afterDomainCount: 1,
      sharedDomains: [
        { domainId: 'west', copyIds: ['copy-a', 'copy-b'], destinationIds: ['dest-a', 'dest-b'] },
      ],
    });
  });

  it('uses stable placement identities when a destination display name is renamed', () => {
    const report = reviewBackupCopyIndependence(
      input({
        before: {
          inventoryComplete: true,
          placements: [
            placement('copy-a', 'dest-stable', 'west'),
            placement('copy-b', 'dest-b', 'east'),
          ],
        },
        after: {
          inventoryComplete: true,
          placements: [
            placement('copy-a', 'dest-stable', 'west'),
            placement('copy-b', 'dest-b', 'east'),
          ],
        },
      }),
    );
    expect(report.assessments[0]).toMatchObject({
      status: 'independent',
      beforeDomainCount: 2,
      afterDomainCount: 2,
    });
  });

  it('counts distinct domains rather than destinations and preserves independent surviving copies', () => {
    const report = reviewBackupCopyIndependence(
      input({
        minimumIndependentDomains: 1,
        after: {
          inventoryComplete: true,
          placements: [
            placement('copy-a', 'dest-a', 'west'),
            placement('copy-b', 'dest-b', 'east'),
            placement('copy-c', 'dest-c', 'south'),
          ],
        },
        before: {
          inventoryComplete: true,
          placements: [
            placement('copy-a', 'dest-a', 'west'),
            placement('copy-b', 'dest-b', 'east'),
            placement('copy-c', 'dest-c', 'south'),
          ],
        },
      }),
    );
    expect(report.assessments[0]).toMatchObject({
      status: 'independent',
      beforeDomainCount: 3,
      afterDomainCount: 3,
      sharedDomains: [],
    });
  });

  it('keeps missing domain labels unknown and reports mixed scopes as invalid', () => {
    const missing = reviewBackupCopyIndependence(
      input({
        after: {
          inventoryComplete: true,
          placements: [
            placement('copy-a', 'dest-a', undefined),
            placement('copy-b', 'dest-b', 'west'),
          ],
        },
      }),
    );
    expect(missing.assessments[0]?.status).toBe('unknown');
    expect(() =>
      reviewBackupCopyIndependence(
        input({
          after: {
            inventoryComplete: true,
            placements: [
              placement('copy-a', 'dest-a', 'west', 'set-1', 'region'),
              placement('copy-b', 'dest-b', 'east', 'set-1', 'account'),
            ],
          },
        }),
      ),
    ).toThrow(/^invalid normalized input$/);
  });

  it('rejects unsafe opaque identities without echoing them and does not mutate inputs', () => {
    const secret = 'https://user:password@example.invalid/backup';
    expect(() =>
      reviewBackupCopyIndependence(
        input({
          after: { inventoryComplete: true, placements: [placement(secret, 'dest-a', 'west')] },
        }),
      ),
    ).toThrow(/^invalid normalized input$/);
    const supplied = input();
    const before = structuredClone(supplied);
    reviewBackupCopyIndependence(supplied);
    expect(supplied).toEqual(before);
  });
});
