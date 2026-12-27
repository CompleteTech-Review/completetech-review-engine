import Link from 'next/link';
import { ExampleOverviewPanels } from './overview-panels';
import RepositoryPolicyPreview from './repository-policy';
import ProviderConnectionsPreview from './provider-connections';

const tenants = [
  { id: 'north', name: 'North (example)' },
  { id: 'south', name: 'South (example)' },
] as const;

export default async function DashboardPreview({
  searchParams,
}: {
  searchParams: Promise<{ tenant?: string | string[] }>;
}) {
  const requested = (await searchParams).tenant;
  const selected = tenants.find((tenant) => tenant.id === requested);
  return (
    <main className="shell">
      <h1>Dashboard preview</h1>
      <p>Example data only. This preview does not represent your access or connect to GitHub.</p>
      <nav aria-label="Example tenants">
        <ul>
          {tenants.map((tenant) => (
            <li key={tenant.id}>
              <Link
                href={`/dashboard-preview?tenant=${tenant.id}`}
                aria-current={selected?.id === tenant.id ? 'page' : undefined}
              >
                {tenant.name}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <p>{selected ? `Selected: ${selected.name}` : 'Select an example tenant.'}</p>
      {selected && (
        <p>
          <Link href="/dashboard-preview/review">View fictional review details</Link>
        </p>
      )}
      {selected && <ExampleOverviewPanels />}
      <RepositoryPolicyPreview />
      <ProviderConnectionsPreview />
      <Link href="/">Return home</Link>
    </main>
  );
}
