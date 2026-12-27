export function simulateTenantPool(
  beforeQuery?: (sql: string) => Promise<void>,
  beforeEnd?: () => Promise<void>,
): {
  waitingCount(): number;
  checkoutCount(): number;
  queryCount(): number;
};
