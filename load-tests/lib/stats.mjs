/* إحصاءات التقرير: مقاييس لكل سيناريو لا رقم واحد يبتلع الجميع. */

export function percentile(values, ratio) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(sorted.length * ratio) - 1),
  );
  return Math.round(sorted[index]);
}

export function latencyOf(values) {
  if (values.length === 0) {
    return { average: 0, p50: 0, p95: 0, p99: 0, max: 0 };
  }
  const sum = values.reduce((total, value) => total + value, 0);
  return {
    average: Math.round(sum / values.length),
    p50: percentile(values, 0.5),
    p95: percentile(values, 0.95),
    p99: percentile(values, 0.99),
    max: Math.round(Math.max(...values)),
  };
}

export function emptyBucket() {
  return { samples: [], errors: [] };
}

/** تقرير السيناريوهات من العينات والأخطاء المجمّعة. */
export function buildScenarios(buckets) {
  const scenarios = {};
  for (const [name, bucket] of Object.entries(buckets)) {
    const failures = bucket.errors.length;
    scenarios[name] = {
      requests: bucket.samples.length + failures,
      ok: bucket.samples.length,
      errors: failures,
      errorsByStatus: countByStatus(bucket.errors),
      latencyMs: latencyOf(bucket.samples),
    };
  }
  return scenarios;
}

export function countByStatus(errors) {
  const counts = {};
  for (const item of errors) {
    const key = String(item.status ?? 0);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}
