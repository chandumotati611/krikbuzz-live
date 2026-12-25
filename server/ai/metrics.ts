import type { AiTask } from './types.js';

type TaskCounters = {
  success: number;
  fallback: number;
  invalid: number;
  quotaRejected: number;
  throttled: number;
  unavailable: number;
  cacheHits: number;
  latencies: number[];
};

const MAX_LATENCY_SAMPLES = 200;

function emptyCounters(): TaskCounters {
  return {
    success: 0,
    fallback: 0,
    invalid: 0,
    quotaRejected: 0,
    throttled: 0,
    unavailable: 0,
    cacheHits: 0,
    latencies: []
  };
}

function summarizeLatencies(samples: number[]) {
  if (!samples.length) return { count: 0, p50Ms: 0, p95Ms: 0, maxMs: 0 };
  const sorted = samples.slice().sort((a, b) => a - b);
  return {
    count: sorted.length,
    p50Ms: sorted[Math.floor(sorted.length * 0.5)],
    p95Ms: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))],
    maxMs: sorted[sorted.length - 1]
  };
}

/**
 * Privacy-safe operational counters. Never stores prompts, chat text, keys, or user identifiers.
 */
export class AiMetrics {
  private readonly tasks: Record<AiTask, TaskCounters> = {
    commentary: emptyCounters(),
    chat: emptyCounters(),
    ask: emptyCounters(),
    summary: emptyCounters()
  };
  private queueDepth = 0;

  record(
    task: AiTask,
    kind: 'success' | 'fallback' | 'invalid' | 'quotaRejected' | 'throttled' | 'unavailable' | 'cacheHits',
    latencyMs?: number
  ) {
    const entry = this.tasks[task];
    entry[kind]++;
    if (latencyMs !== undefined && Number.isFinite(latencyMs) && latencyMs >= 0) {
      entry.latencies.push(Math.round(latencyMs));
      if (entry.latencies.length > MAX_LATENCY_SAMPLES) entry.latencies.shift();
    }
  }

  setQueueDepth(depth: number) {
    this.queueDepth = Math.max(0, Math.trunc(depth));
  }

  snapshot() {
    const out: Record<string, unknown> = { queueDepth: this.queueDepth };
    for (const task of ['commentary', 'chat', 'ask', 'summary'] as const) {
      const c = this.tasks[task];
      out[task] = {
        success: c.success,
        fallback: c.fallback,
        invalid: c.invalid,
        quotaRejected: c.quotaRejected,
        throttled: c.throttled,
        unavailable: c.unavailable,
        cacheHits: c.cacheHits,
        latency: summarizeLatencies(c.latencies)
      };
    }
    return out;
  }
}
