import TenantDashboard from './tenant-dashboard';

export default async function DashboardPage({ params }: { params: Promise<{ tenantId: string }> }) {
  const { tenantId } = await params;
  return <TenantDashboard key={tenantId} tenantId={tenantId} />;
}
