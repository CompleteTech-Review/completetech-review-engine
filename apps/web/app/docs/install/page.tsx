import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = {
  title: 'Install — CompleteTech Review',
  description: 'Run CompleteTech Review locally or prepare for the hosted GitHub App.',
};

export default function InstallPage() {
  return (
    <article className="docs-article">
      <p className="eyebrow">Install</p>
      <h1>Run CompleteTech Review.</h1>
      <p className="docs-lead">
        The repository is installable today as a local development stack. The hosted GitHub App and
        Marketplace listing are planned for a later milestone.
      </p>

      <section>
        <h2>Prerequisites</h2>
        <ul className="docs-list">
          <li>
            Node.js 24 (see <code>.nvmrc</code> and <code>.node-version</code>).
          </li>
          <li>pnpm 10.</li>
          <li>Docker for Postgres, Temporal and object storage.</li>
        </ul>
      </section>

      <section>
        <h2>Local development</h2>
        <ol className="docs-steps">
          <li>Clone the repository and install the workspace.</li>
          <li>Copy the example environment file.</li>
          <li>Start and verify the local services.</li>
          <li>Build the workspace dependencies once, then run the API, worker and web app.</li>
        </ol>
        <pre className="docs-code">
          <code>{`pnpm install
cp .env.example .env
pnpm seed
pnpm seed:check
pnpm build
pnpm dev`}</code>
        </pre>
        <p>
          The web app is the customer and operator surface at <code>http://localhost:3001</code>.
          The API health endpoint is <code>http://localhost:3000/healthz</code>.
        </p>
        <table className="docs-table">
          <caption className="sr-only">Local services</caption>
          <thead>
            <tr>
              <th scope="col">Service</th>
              <th scope="col">Address</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Web app</td>
              <td>
                <code>http://localhost:3001</code>
              </td>
            </tr>
            <tr>
              <td>API</td>
              <td>
                <code>http://localhost:3000</code>
              </td>
            </tr>
            <tr>
              <td>Temporal UI</td>
              <td>
                <code>http://localhost:8080</code>
              </td>
            </tr>
            <tr>
              <td>Postgres</td>
              <td>
                <code>localhost:5432</code>
              </td>
            </tr>
          </tbody>
        </table>
      </section>

      <section>
        <h2>Try the mock review</h2>
        <p>
          The mock review runs a deterministic agent through the mock model gateway, composes the
          consolidated review and writes a dry-run payload without publishing to GitHub.
        </p>
        <pre className="docs-code">
          <code>pnpm review:mock</code>
        </pre>
      </section>

      <section>
        <h2>Hosted GitHub App</h2>
        <p>
          <span className="badge">Planned</span> The hosted install flow will create or select a
          tenant, install the review GitHub App on selected repositories, and open the dashboard. It
          is not published yet; do not expect a Marketplace listing or a live webhook endpoint at
          this milestone.
        </p>
      </section>

      <p>
        Next: read the <Link href="/docs/configuration">configuration reference</Link> to understand
        the policy that controls a review.
      </p>
    </article>
  );
}
