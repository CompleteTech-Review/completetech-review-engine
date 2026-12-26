const settings = [
  {
    name: 'Agents',
    value: 'Security, reliability',
    source: 'Base file',
    constraint: 'Security agent is mandatory',
  },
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
  {
    name: 'Budget',
    value: '12 review units',
    source: 'Base file',
    constraint: 'At most 20 review units',
  },
  {
    name: 'Threshold',
    value: '0.8 confidence',
    source: 'Base file',
    constraint: 'At least 0.7 confidence',
  },
] as const;

export default function RepositoryPolicyPreview() {
  return (
    <section aria-labelledby="example-policy-heading">
      <h2 id="example-policy-heading">Example repository policy</h2>
      <p>
        Example data only. Sources and constraints shown here do not describe your repositories.
      </p>
      <table>
        <caption>Example effective settings and inherited constraints</caption>
        <thead>
          <tr>
            <th scope="col">Setting</th>
            <th scope="col">Value</th>
            <th scope="col">Source</th>
            <th scope="col">Inherited constraint</th>
          </tr>
        </thead>
        <tbody>
          {settings.map((setting) => (
            <tr key={setting.name}>
              <th scope="row">{setting.name}</th>
              <td>{setting.value}</td>
              <td>{setting.source}</td>
              <td>{setting.constraint}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
