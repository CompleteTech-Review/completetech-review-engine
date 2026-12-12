import { z } from 'zod';
import { AGENT_CATALOG } from './agent-catalog.js';
import { CHANGED_AREA_TAXONOMY_VERSION, ChangedAreaSchema } from './routing-areas.js';

export const ROUTING_FLOOR_TABLE_VERSION = 'ctr-routing-floor-v1' as const;

const CatalogAgentKeySchema = z.enum(AGENT_CATALOG.map(({ key }) => key));
const RoutingFloorRowSchema = z
  .array(CatalogAgentKeySchema)
  .min(1)
  .refine((keys) => new Set(keys).size === keys.length, {
    message: 'routing floor row must contain unique catalog keys',
  })
  .readonly();

export const RoutingFloorTableSchema = z
  .strictObject({
    version: z.literal(ROUTING_FLOOR_TABLE_VERSION),
    taxonomyVersion: z.literal(CHANGED_AREA_TAXONOMY_VERSION),
    rows: z.record(ChangedAreaSchema, RoutingFloorRowSchema).readonly(),
  })
  .readonly();

/** Replacement mapping derived from ctr-areas-v1 and the specialist catalog. */
export const ROUTING_FLOOR_TABLE_V1 = RoutingFloorTableSchema.parse({
  version: ROUTING_FLOOR_TABLE_VERSION,
  taxonomyVersion: CHANGED_AREA_TAXONOMY_VERSION,
  rows: {
    'ai-ml': ['model-guard'],
    api: ['api-shield'],
    'auth-security': ['threat-sentinel', 'trust-keeper'],
    'ci-cd': ['pipeline-guard'],
    configuration: ['infra-sentry'],
    database: ['data-guard'],
    dependencies: ['supply-shield'],
    documentation: ['doc-smith'],
    frontend: ['frontend-forge'],
    general: ['clean-code'],
    infrastructure: ['infra-sentry'],
    localization: ['locale-guard'],
    observability: ['signal-watch'],
    source: ['clean-code'],
    tests: ['test-pilot'],
  },
});
