import { createToolCacheReport, type ToolCacheReport } from './tool-cache-report.js';
import type { MemoryToolResultStore } from './tool-result-cache.js';

export type ToolCacheReportSink = (report: ToolCacheReport) => Promise<void>;

export type ToolCacheReportDeliveryResult =
  | { readonly status: 'delivered'; readonly report: ToolCacheReport }
  | {
      readonly status: 'failed';
      readonly reason: 'sink_rejected';
      readonly report: ToolCacheReport;
    };

/**
 * Captures an immutable tool cache report for a trusted catalog and hands it
 * to an injected asynchronous sink. Invalid catalog input fails before the
 * sink is called; sink rejections and throws are reported without exposing
 * exception text.
 */
export async function deliverToolCacheReport(
  store: MemoryToolResultStore,
  trustedToolIds: readonly string[],
  sink: ToolCacheReportSink,
): Promise<ToolCacheReportDeliveryResult> {
  if (typeof sink !== 'function') throw new TypeError('Invalid tool cache report sink');

  const report = createToolCacheReport(store, trustedToolIds);
  try {
    await sink(report);
  } catch {
    return Object.freeze({ status: 'failed', reason: 'sink_rejected', report });
  }
  return Object.freeze({ status: 'delivered', report });
}
