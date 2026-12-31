import {
  combinedPresetMetricsReport,
  type CombinedPresetMetricsInput,
} from './combined-preset-metrics.js';
import { mappedInlineCommentsReport } from './mapped-inline-comments.js';

export interface PresetPrInlineIntegrationReport {
  readonly version: 1;
  readonly groups: Array<
    CombinedPresetMetricsReportGroup & {
      inlineCommentCoverage: ReturnType<
        typeof mappedInlineCommentsReport
      >['groups'][number]['inlineCommentCoverage'];
      totalInlineComments: number;
      inlineCommentsPerMappedPr: number | null;
      inlineCommentsPerMappedPrStatus: 'measured' | 'not_measured';
    }
  >;
}

type CombinedPresetMetricsReportGroup = ReturnType<
  typeof combinedPresetMetricsReport
>['groups'][number];

const groupIdentity = (group: {
  corpusDigest: string;
  configuration: {
    agent: string;
    agentVersion: string;
    preset: string;
    presetVersion: string;
    model: string;
    modelVersion: string;
  };
}) =>
  JSON.stringify([
    group.corpusDigest,
    group.configuration.agent,
    group.configuration.agentVersion,
    group.configuration.preset,
    group.configuration.presetVersion,
    group.configuration.model,
    group.configuration.modelVersion,
  ]);

/**
 * Combines case-based quality, cost and first-review metrics with measured
 * inline comments per mapped PR. Both component reports receive the same
 * evaluation and mapping evidence; the report performs no I/O.
 */
export function presetPrInlineIntegrationReport(
  input: CombinedPresetMetricsInput,
): PresetPrInlineIntegrationReport {
  const combined = combinedPresetMetricsReport(input);
  const mapped = mappedInlineCommentsReport({
    evaluations: input.evaluations,
    mappings: input.mappings,
  });
  const mappedGroups = new Map(mapped.groups.map((group) => [groupIdentity(group), group]));
  if (
    mappedGroups.size !== combined.groups.length ||
    combined.groups.some((group) => !mappedGroups.has(groupIdentity(group)))
  )
    throw new Error('Inconsistent preset group coverage');

  return {
    version: 1,
    groups: combined.groups.map((group) => {
      const mappedGroup = mappedGroups.get(groupIdentity(group));
      if (
        !mappedGroup ||
        JSON.stringify(group.configurationDigests) !==
          JSON.stringify(mappedGroup.configurationDigests)
      )
        throw new Error('Inconsistent configuration digest coverage');
      return {
        ...group,
        inlineCommentCoverage: mappedGroup.inlineCommentCoverage,
        totalInlineComments: mappedGroup.totalInlineComments,
        inlineCommentsPerMappedPr: mappedGroup.inlineCommentsPerMappedPr,
        inlineCommentsPerMappedPrStatus: mappedGroup.inlineCommentsPerMappedPrStatus,
      };
    }),
  };
}
