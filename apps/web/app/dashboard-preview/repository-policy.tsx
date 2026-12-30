import { createRepositoryPolicyExample, exampleInheritedPolicy } from './policy-settings';

export default function RepositoryPolicyPreview({
  inherited = exampleInheritedPolicy,
}: {
  readonly inherited?: Parameters<typeof createRepositoryPolicyExample>[0];
}) {
  const example = createRepositoryPolicyExample(inherited);

  return (
    <section aria-labelledby="example-policy-heading">
      <h2 id="example-policy-heading">Example repository policy</h2>
      <p>
        Example data only. Sources and constraints shown here do not describe your repositories.
        Fixture-only fields are labeled separately from resolved policy values.
      </p>
      <table>
        <caption>Example effective settings and inherited constraints</caption>
        <thead>
          <tr>
            <th scope="col">Setting</th>
            <th scope="col">Value</th>
            <th scope="col">Source</th>
            <th scope="col">Constraint</th>
          </tr>
        </thead>
        <tbody>
          {example.settings.map((setting) => (
            <tr key={setting.name}>
              <th scope="row">{setting.name}</th>
              <td>{setting.value}</td>
              <td>{setting.source}</td>
              <td>{setting.constraint}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {example.previews.map((change) => (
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
            <>
              <p>{`Blocked: ${change.preview.field}`}</p>
              <p>{`Current effective agents remain: ${example.effectiveValues.mandatoryAgents.join(', ') || 'None'}`}</p>
              <p>{`Current effective budget remains: ${example.effectiveValues.maxReviewUnits ?? 'No cap'} review units`}</p>
            </>
          )}
        </section>
      ))}
    </section>
  );
}
