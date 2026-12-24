import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = {
  title: 'Install — CompleteTech Review',
  description: 'Run CompleteTech Review locally and compare the planned GitHub App permissions.',
};

export default function InstallPage() {
  return (
    <article className="docs-article">
      <p className="eyebrow">Install</p>
      <h1>Run CompleteTech Review.</h1>
      <p className="docs-lead">
        Run the local stack today or review the{' '}
        <a href="#app-permissions">planned GitHub App permissions</a> before choosing repositories.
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

      <section id="app-permissions">
        <h2>Planned GitHub App permissions</h2>
        <p>
          Hosted installation and the Marketplace listing are still in development. Installing
          Review will not install Tech Writer.
        </p>
        <p>
          On your personal account, you choose which repositories each app can access. Organization
          owners can install apps and select repositories for their organization.
        </p>
        <p>
          If organization policy allows it, repository admins can install an app for repositories
          they administer only when it requests neither organization permissions nor repository
          administration. Otherwise, ask an organization owner to install it. See the{' '}
          <a href="https://docs.github.com/en/apps/using-github-apps/installing-a-github-app-from-a-third-party#requirements-to-install-a-github-app">
            GitHub App installation requirements
          </a>
          .
        </p>
        <ul className="docs-list">
          <li>
            <strong>Review</strong> will read repository metadata, code and pull requests to assess
            changes. It will post review comments and update its checks. It cannot edit issues,
            milestones or Projects, push code or merge pull requests.
          </li>
          <li>
            <strong>Tech Writer</strong> is an optional planner. It will read issues and reply to
            planning commands. Someone with repository write access must approve the exact draft
            before the planner can create or update issues, labels, milestones and GitHub Project
            items. It cannot change code, submit reviews or update checks.
          </li>
        </ul>
        <p>
          To add items to an organization’s Project, Tech Writer would need{' '}
          <a href="https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/automating-projects-using-actions">
            separate read and write access to organization Projects
          </a>
          . The exact permissions for both apps are still under review.
        </p>
        <p>
          The <Link href="/docs/tech-writer">Tech Writer guide</Link> explains how to approve a
          draft and verify what the planner wrote.
        </p>
      </section>

      <p>
        Read the <Link href="/docs/configuration">configuration reference</Link> to understand the
        policy that controls a review.
      </p>
    </article>
  );
}
