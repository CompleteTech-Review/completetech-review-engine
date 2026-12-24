import Link from 'next/link';

export default function HomePage() {
  return (
    <main className="shell">
      <p className="eyebrow">CompleteTech Review</p>
      <h1>Reviews that show their evidence.</h1>
      <p className="lede">
        Thirty specialist agents review every pull request. Every finding carries an evidence level,
        and only verified findings can block a merge.
      </p>
      <dl className="status">
        <div>
          <dt>API</dt>
          <dd>Scaffolded</dd>
        </div>
        <div>
          <dt>Worker</dt>
          <dd>Scaffolded</dd>
        </div>
        <div>
          <dt>Dashboard</dt>
          <dd>Scaffolded</dd>
        </div>
      </dl>
      <p className="note">
        To check repository access, open the workspace link from your organization and sign in with
        GitHub. The preview uses example data only.
      </p>
      <Link className="home-link" href="/docs">
        Read the documentation
      </Link>
    </main>
  );
}
