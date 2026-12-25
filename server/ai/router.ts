import { estimateTokens } from './providers.js';
import type { AiMetrics } from './metrics.js';
import type { AiBudget, AiRequest, AiResult, AiTask, ProviderClient } from './types.js';

function parseList(value: string | undefined, fallback: string[]) {
  const list = (value ?? '')
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);
  return list.length ? list : fallback;
}

export function defaultRoutes(): Record<AiTask, string[]> {
  return {
    // Keep commentary outside the Gemini budget by default.
    commentary: parseList(process.env.COMMENTARY_PROVIDERS, ['local']),
    chat: parseList(process.env.MODERATION_PROVIDERS, ['openai', 'gemini']),
    ask: parseList(process.env.ASK_PROVIDERS, ['gemini']),
    summary: parseList(process.env.SUMMARY_PROVIDERS, ['gemini'])
  };
}

export type RouterOptions = {
  providers: Record<string, ProviderClient>;
  budget: AiBudget;
  metrics: AiMetrics;
  routes?: Partial<Record<AiTask, string[]>>;
  maxAttemptsPerCall?: number;
  requireViewerForBackground?: boolean;
  isWatching?: () => boolean;
};

/**
 * Sequential bounded router: never fans out to multiple providers simultaneously
 * and never retries the same failing provider in a tight loop.
 */
export function createAiRouter(opts: RouterOptions) {
  const baseRoutes = defaultRoutes();
  const routes: Record<AiTask, string[]> = {
    commentary: opts.routes?.commentary ?? baseRoutes.commentary,
    chat: opts.routes?.chat ?? baseRoutes.chat,
    ask: opts.routes?.ask ?? baseRoutes.ask,
    summary: opts.routes?.summary ?? baseRoutes.summary
  };
  const maxAttempts = Math.max(1, opts.maxAttemptsPerCall ?? 2);

  async function run(
    req: AiRequest,
    validator?: (result: AiResult) => boolean
  ): Promise<AiResult> {
    const started = Date.now();
    const deadlineAt = started + Math.max(250, req.deadlineMs);
    const candidates = routes[req.task] ?? [];
    let attempts = 0;
    let last: AiResult = {
      outcome: 'unavailable',
      text: '',
      provider: 'none',
      model: 'none',
      latencyMs: 0,
      errorCode: 'no_configured_provider'
    };

    for (const name of candidates) {
      if (attempts >= maxAttempts) break;
      const client = opts.providers[name];
      if (!client || !client.configured()) continue;

      const remainingMs = deadlineAt - Date.now();
      if (remainingMs < 200) {
        last = { ...last, outcome: 'unavailable', errorCode: 'deadline_exceeded' };
        break;
      }

      const estimated = estimateTokens(req);
      const requireViewer =
        Boolean(opts.requireViewerForBackground) &&
        (req.task === 'commentary' || req.task === 'summary');
      const reserveReq = {
        task: req.task,
        provider: client.name,
        model: client.model,
        estimatedTokens: estimated,
        requireViewer,
        watching: opts.isWatching?.()
      };
      const reservation = await opts.budget.reserve(reserveReq);
      if (!reservation.allowed) {
        opts.metrics.record(req.task, 'quotaRejected');
        last = {
          outcome: reservation.reason === 'backoff' ? 'throttled' : 'budget_exhausted',
          text: '',
          provider: client.name,
          model: client.model,
          latencyMs: Date.now() - started,
          errorCode: reservation.reason
        };
        continue;
      }

      attempts++;
      const res = await client.generate({ ...req, deadlineMs: remainingMs });
      if (reservation.reservationId && res.usage?.totalTokens) {
        await opts.budget.reconcile(reserveReq, reservation.reservationId, res.usage.totalTokens);
      }

      if (res.outcome === 'throttled') {
        await opts.budget.setBackoff(client.name, client.model, res.retryAfterMs ?? 60_000);
        opts.metrics.record(req.task, 'throttled', res.latencyMs);
        last = res;
        continue;
      }
      if (res.outcome === 'unavailable') {
        // Short circuit-break to avoid hammering a failing provider (faster recovery for local container).
        const fallbackBackoff = client.name === 'local' ? 2_000 : 15_000;
        await opts.budget.setBackoff(client.name, client.model, res.retryAfterMs ?? fallbackBackoff);
        opts.metrics.record(req.task, 'unavailable', res.latencyMs);
        last = res;
        continue;
      }
      if (res.outcome === 'invalid' || (validator && !validator(res))) {
        opts.metrics.record(req.task, 'invalid', res.latencyMs);
        last = { ...res, outcome: 'invalid', text: '' };
        continue;
      }
      opts.metrics.record(req.task, 'success', res.latencyMs);
      return res;
    }

    opts.metrics.record(req.task, 'fallback', Date.now() - started);
    return last;
  }

  return { run, routes };
}

export type AiRouter = ReturnType<typeof createAiRouter>;
