const UNITS = {
  DeliverySucceeded: 'Count',
  DeliveryFailed: 'Count',
  DeliveryLatency: 'Milliseconds',
} as const;
type Metric = keyof typeof UNITS;

/**
 * CloudWatch Embedded Metric Format: merged into a JSON log line, these fields make CloudWatch
 * record the values as metrics in the Hookly namespace, with no PutMetricData calls.
 * Deliberately no per-endpoint dimension: each distinct value is a separately billed metric.
 */
export function metrics(values: Partial<Record<Metric, number>>, now = Date.now()) {
  const names = Object.keys(values) as Metric[];
  return {
    _aws: {
      Timestamp: now,
      CloudWatchMetrics: [
        {
          Namespace: 'Hookly',
          Dimensions: [['Service']],
          Metrics: names.map((Name) => ({ Name, Unit: UNITS[Name] })),
        },
      ],
    },
    Service: 'worker',
    ...values,
  };
}
