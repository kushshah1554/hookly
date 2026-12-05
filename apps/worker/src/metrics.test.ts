import { expect, it } from 'vitest';
import { metrics } from './metrics.js';

it('builds an EMF block declaring exactly the metrics it carries', () => {
  expect(metrics({ DeliverySucceeded: 1, DeliveryLatency: 42 }, 1000)).toEqual({
    _aws: {
      Timestamp: 1000,
      CloudWatchMetrics: [
        {
          Namespace: 'Hookly',
          Dimensions: [['Service']],
          Metrics: [
            { Name: 'DeliverySucceeded', Unit: 'Count' },
            { Name: 'DeliveryLatency', Unit: 'Milliseconds' },
          ],
        },
      ],
    },
    Service: 'worker',
    DeliverySucceeded: 1,
    DeliveryLatency: 42,
  });
});
