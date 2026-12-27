export function ExampleOverviewPanels() {
  return (
    <section aria-labelledby="example-overview">
      <h2 id="example-overview">Organization overview</h2>
      <p>Fictional example · USD · example reporting period</p>
      <section aria-labelledby="example-spend">
        <h3 id="example-spend">Spend</h3>
        <dl>
          <dt>Committed</dt>
          <dd>$12.00</dd>
          <dt>Reserved</dt>
          <dd>$4.00</dd>
          <dt>Actual</dt>
          <dd>$9.00</dd>
        </dl>
        <p>
          Committed is the requested cost admitted; reserved is the amount still open; actual is
          usage recorded. These values overlap and should not be added together.
        </p>
      </section>
      <section aria-labelledby="example-providers">
        <h3 id="example-providers">Provider health</h3>
        <p>Example provider A: Healthy · Example provider B: Degraded</p>
        <h3>Model coverage</h3>
        <ul>
          <li>Example model A: Available through example provider A</li>
          <li>Example model B: Unavailable through example provider B</li>
        </ul>
      </section>
    </section>
  );
}

export function UnavailableOverviewPanels() {
  return (
    <section aria-labelledby="overview-panels">
      <h2 id="overview-panels">Organization overview</h2>
      <h3>Spend</h3>
      <p>Spend data is unavailable.</p>
      <h3>Provider health and model coverage</h3>
      <p>Provider health and model coverage data is unavailable.</p>
    </section>
  );
}
