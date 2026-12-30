import type { App } from '@ctr/github-app';
import type { DeliveryObservation, DeliveryStatusSink } from './delivery-observations.js';

type RecordedDeliveryStatus = Pick<
  DeliveryObservation,
  'app' | 'id' | 'deliveredAt' | 'statusCode' | 'redelivery'
>;

/** Offline, process-local sink for exercising delivery observation replay. */
export class InMemoryDeliveryStatusFixture implements DeliveryStatusSink {
  private readonly records = new Map<string, RecordedDeliveryStatus>();

  async record(observation: DeliveryObservation): Promise<void> {
    const copy: RecordedDeliveryStatus = {
      app: observation.app,
      id: observation.id,
      deliveredAt: observation.deliveredAt,
      statusCode: observation.statusCode,
      redelivery: observation.redelivery,
    };
    const key = this.key(copy.app, copy.id);
    const previous = this.records.get(key);
    if (previous) {
      if (
        previous.deliveredAt !== copy.deliveredAt ||
        previous.statusCode !== copy.statusCode ||
        previous.redelivery !== copy.redelivery
      ) {
        throw new Error('Conflicting delivery status observation');
      }
      return;
    }
    this.records.set(key, copy);
  }

  get(app: App, id: number): RecordedDeliveryStatus | undefined {
    const record = this.records.get(this.key(app, id));
    return record ? { ...record } : undefined;
  }

  values(): RecordedDeliveryStatus[] {
    return [...this.records.values()].map((record) => ({ ...record }));
  }

  private key(app: App, id: number): string {
    return `${app}:${id}`;
  }
}
