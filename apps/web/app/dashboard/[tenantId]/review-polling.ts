// Schedule only after the previous request finishes, including after failures.
export function pollReviews(request: () => Promise<void>): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = async () => {
    try {
      await request();
    } catch {
      // The caller displays the failure; keep the next refresh scheduled.
    } finally {
      if (!stopped) timer = setTimeout(() => void run(), 15_000);
    }
  };
  void run();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
