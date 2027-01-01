import {
  previewRepositoryPolicyChange,
  type PolicyDocument,
  type PolicyLayer,
  type RepositoryPolicyChangePreview,
} from '@ctr/core';
import { resolvePolicyPreview, type PolicyPreviewInput } from './policy-resolution';

const illustrations = [
  {
    name: 'Models',
    value: 'Example A',
    source: 'Server',
    constraint: 'Only approved models may be used',
  },
  {
    name: 'Preset',
    value: 'Standard',
    source: 'Base file',
    constraint: 'Mandatory agents cannot be excluded',
  },
  {
    name: 'Risk level',
    value: 'Medium',
    source: 'Server',
    constraint: 'Not provided in this example',
  },
] as const;

interface ExamplePolicyChange {
  readonly id: string;
  readonly heading: string;
  readonly description: string;
  readonly preview: RepositoryPolicyChangePreview;
}

const inherited: PolicyLayer[] = [
  {
    scope: 'platform',
    version: 'platform-1',
    values: { minimumConfidence: 0.7, requireDataIsolation: true },
  },
  {
    scope: 'organization',
    version: 'org-2',
    values: {
      mandatoryAgents: ['security'],
      maxReviewUnits: 20,
      requireVerifier: true,
      allowedProviders: ['alpha', 'beta'],
    },
  },
];
const current = {
  schemaVersion: 1,
  agents: ['security', 'reliability'],
  thresholds: {
    minimumSeverity: 'blocker',
    minimumConfidence: 0.8,
    maxReviewUnits: 12,
    maxInlineComments: 5,
  },
};
const example: PolicyPreviewInput = {
  inherited,
  file: current,
  baseVersion: 'file-7',
  overrideVersion: 'override-3',
  override: {
    agents: ['audit'],
    thresholds: {
      minimumConfidence: 0.75,
      maxReviewUnits: 10,
      maxInlineComments: 5,
      requireVerifier: false,
      allowedProviders: ['alpha'],
    },
  },
};

const exampleChanges: readonly ExamplePolicyChange[] = [
  {
    id: 'example-allowed-policy-change',
    heading: 'Example allowed policy change',
    description:
      'Replace reliability with performance while retaining the mandatory security agent.',
    preview: previewRepositoryPolicyChange(
      current,
      { ...current, agents: ['security', 'performance'] },
      example.baseVersion,
      inherited,
    ),
  },
  {
    id: 'example-blocked-policy-change',
    heading: 'Example blocked policy change',
    description:
      'Replace agents with performance only, removing the mandatory security agent. The inherited organization policy rejects removing security.',
    preview: previewRepositoryPolicyChange(
      current,
      { ...current, agents: ['performance'] },
      example.baseVersion,
      inherited,
    ),
  },
];

function formatValue(
  field: keyof PolicyDocument,
  value: PolicyDocument[keyof PolicyDocument] | undefined,
  inherited = false,
) {
  if (value === undefined) return 'Not set';
  if (value === null) return field === 'allowedProviders' ? 'Any provider' : 'No cap';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value)) {
    if (!value.length) return 'None';
    if (inherited && field === 'mandatoryAgents') {
      const names = value.join(', ');
      return (
        names.charAt(0).toUpperCase() +
        names.slice(1) +
        (value.length === 1 ? ' agent is mandatory' : ' agents are mandatory')
      );
    }
    return value.join(', ');
  }
  const display =
    field === 'maxReviewUnits' ? `${value} review units` : String(value).replaceAll('_', ' ');
  if (!inherited) return display;
  return field === 'maxReviewUnits' || field === 'maxInlineComments'
    ? `At most ${display}`
    : `At least ${display}`;
}

export function PolicyComparison(input: PolicyPreviewInput) {
  const preview = resolvePolicyPreview(input);
  if (!preview) return <p>Example policy comparison unavailable.</p>;

  return (
    <div
      role="region"
      aria-labelledby="policy-comparison"
      tabIndex={0}
      style={{ overflowX: 'auto' }}
    >
      <table className="docs-table">
        <caption id="policy-comparison">
          Thresholds and mandatory agents for {preview.baseVersion} and {preview.overrideVersion}
        </caption>
        <thead>
          <tr>
            <th scope="col">Setting</th>
            <th scope="col">Inherited constraint</th>
            <th scope="col">Base file</th>
            <th scope="col">Attempted server override</th>
            <th scope="col">Effective value</th>
            <th scope="col">Source</th>
            <th scope="col">Resolution</th>
          </tr>
        </thead>
        <tbody>
          {preview.rows.map((row) => (
            <tr key={row.field}>
              <th scope="row">{row.label}</th>
              <td>{formatValue(row.field, row.inherited, true)}</td>
              <td>{formatValue(row.field, row.file)}</td>
              <td>{formatValue(row.field, row.attempted)}</td>
              <td>{formatValue(row.field, row.effective)}</td>
              <td>{row.source}</td>
              <td>{row.resolution}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function RepositoryPolicyPreview() {
  return (
    <section aria-labelledby="example-policy-heading">
      <h2 id="example-policy-heading">Example repository policy</h2>
      <p>
        Example data only. Sources and constraints shown here do not describe your repositories.
      </p>
      <p>
        The server can add mandatory agents and tighten limits. If a proposal weakens a limit, the
        file or inherited constraint stays in effect.
      </p>
      <PolicyComparison {...example} />
      <table className="docs-table">
        <caption>Illustrative settings outside the resolver</caption>
        <thead>
          <tr>
            <th scope="col">Setting</th>
            <th scope="col">Value</th>
            <th scope="col">Source</th>
            <th scope="col">Inherited constraint</th>
          </tr>
        </thead>
        <tbody>
          {illustrations.map((setting) => (
            <tr key={setting.name}>
              <th scope="row">{setting.name}</th>
              <td>{setting.value}</td>
              <td>{setting.source}</td>
              <td>{setting.constraint}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>These separate examples compare changes to the base file before server overrides.</p>
      {exampleChanges.map((change) => (
        <section key={change.id} aria-labelledby={change.id}>
          <h3 id={change.id}>{change.heading}</h3>
          <p>{change.description}</p>
          {change.preview.allowed ? (
            <div>
              <p>Allowed</p>
              <p>{`Added agents: ${change.preview.addedAgents.join(', ') || 'None'}`}</p>
              <p>{`Removed agents: ${change.preview.removedAgents.join(', ') || 'None'}`}</p>
            </div>
          ) : (
            <p>{`Blocked: ${change.preview.field}`}</p>
          )}
        </section>
      ))}
    </section>
  );
}
