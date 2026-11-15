/** Attempt all owned finalizers and retain each failure, including an optional primary. */
export async function finalizeAdmittedReaderFixture(
  primary: unknown | undefined,
  finalizers: readonly (() => Promise<void>)[],
): Promise<void> {
  const errors: unknown[] = [];
  if (primary !== undefined) errors.push(primary);
  for (const finalize of finalizers) {
    try {
      await finalize();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) throw new AggregateError(errors, 'owned fixture failed');
}
