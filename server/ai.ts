import { sql } from 'drizzle-orm';
import type { Database } from './db.js';
import type { Ball } from './live.js';
import { createAskService } from './ai/ask.js';
import { createMemoryBudget } from './ai/budget.js';
import {
  createCommentaryWorker,
  enqueueCommentaryJob,
  generateBallCommentary,
  templateCommentary,
  validateCommentaryLine,
  type CommentaryUpdate
} from './ai/commentary.js';
import { AiMetrics } from './ai/metrics.js';
import { createModerationService, localAbuseCheck, normalizeForModeration } from './ai/moderation.js';
import {
  createGeminiProvider,
  createGroqProvider,
  createLocalLlamaProvider,
  createOpenAiModerationProvider
} from './ai/providers.js';
import { createAiRouter, type AiRouter } from './ai/router.js';
import { summarizeInnings } from './ai/summary.js';
import type { AiBudget, AiRequest, AiResult, AiTask, ProviderClient, SummaryRecap } from './ai/types.js';

export type Model = (task: AiTask, prompt: string) => Promise<string>;

export {
  AiMetrics,
  createAiRouter,
  createCommentaryWorker,
  createGeminiProvider,
  createGroqProvider,
  createLocalLlamaProvider,
  createMemoryBudget,
  createOpenAiModerationProvider,
  enqueueCommentaryJob,
  generateBallCommentary,
  localAbuseCheck,
  normalizeForModeration,
  summarizeInnings,
  templateCommentary,
  validateCommentaryLine
};
export type { AiBudget, AiRequest, AiResult, AiRouter, AiTask, CommentaryUpdate, ProviderClient, SummaryRecap };

export function wrapLegacyModel(model: Model, name = 'legacy'): ProviderClient {
  return {
    name,
    model: 'custom',
    configured: () => true,
    async generate(req: AiRequest): Promise<AiResult> {
      const started = Date.now();
      try {
        const text = (await model(req.task, req.prompt))?.trim() ?? '';
        const latencyMs = Date.now() - started;
        if (!text) return { outcome: 'unavailable', text: '', provider: name, model: 'custom', latencyMs };
        return { outcome: 'success', text, provider: name, model: 'custom', latencyMs };
      } catch {
        return { outcome: 'unavailable', text: '', provider: name, model: 'custom', latencyMs: Date.now() - started };
      }
    }
  };
}

export type AiService = {
  router: AiRouter;
  metrics: AiMetrics;
  moderate: ReturnType<typeof createModerationService>;
  ask: ReturnType<typeof createAskService>;
  summarize: (db: Database, ball: Ball) => Promise<SummaryRecap>;
  createWorker: (db: Database, publish: (update: CommentaryUpdate) => void) => ReturnType<typeof createCommentaryWorker>;
};

export type AiServiceOptions = {
  providers?: Record<string, ProviderClient>;
  budget?: AiBudget;
  routes?: Partial<Record<AiTask, string[]>>;
  isWatching?: () => boolean;
  requireViewerForBackground?: boolean;
  maxAttemptsPerCall?: number;
};

export function createAiService(opts: AiServiceOptions = {}): AiService {
  const metrics = new AiMetrics();
  const providers = opts.providers ?? {
    local: createLocalLlamaProvider(),
    groq: createGroqProvider(),
    openai: createOpenAiModerationProvider(),
    gemini: createGeminiProvider()
  };
  const budget = opts.budget ?? createMemoryBudget(opts.isWatching ?? (() => true));
  const router = createAiRouter({
    providers,
    budget,
    metrics,
    routes: opts.routes,
    isWatching: opts.isWatching,
    requireViewerForBackground: opts.requireViewerForBackground ?? false,
    maxAttemptsPerCall: opts.maxAttemptsPerCall
  });
  const moderate = createModerationService(router, metrics);
  const askFn = createAskService(router, metrics);

  return {
    router,
    metrics,
    moderate,
    ask: askFn,
    summarize: (db, ball) => summarizeInnings(db, ball, router),
    createWorker: (db, publish) =>
      createCommentaryWorker({ db, router, metrics, publish })
  };
}

export function aiServiceFromModel(model: Model): AiService {
  const custom = wrapLegacyModel(model, 'legacy');
  return createAiService({
    providers: { legacy: custom },
    routes: {
      commentary: ['legacy'],
      chat: ['legacy'],
      ask: ['legacy'],
      summary: ['legacy']
    },
    budget: createMemoryBudget(
      () => true,
      { legacy: { rpm: 10_000, rpd: 1_000_000, tpm: 10_000_000, tpd: 100_000_000 } }
    ),
    maxAttemptsPerCall: 1
  });
}

// Backwards-compatible helpers for existing imports and tests.
export async function allowed(text: string, model: Model): Promise<boolean | null> {
  const service = aiServiceFromModel(model);
  return (await service.moderate(text)).allowed;
}

export async function ask(db: Database, id: string, question: string, model: Model): Promise<string> {
  const service = aiServiceFromModel(model);
  return service.ask(db, id, question);
}

export async function summarize(db: Database, ball: Ball, model: Model): Promise<SummaryRecap> {
  const service = aiServiceFromModel(model);
  return service.summarize(db, ball);
}

export function commentaryWorker(db: Database, model: Model) {
  const service = aiServiceFromModel(model);
  const cache = new Map<string, { commentary: string; provider: string; model: string }>();
  return async (ball: Ball) => {
    const event = JSON.stringify({
      bat: ball.runsBatter,
      extra: ball.extraType,
      extras: ball.runsExtra,
      wicket: ball.wicketType
    });
    const hit = cache.get(event);
    if (hit) {
      await db.execute(sql`
        UPDATE balls SET
          commentary=${hit.commentary},
          commentary_source='cached_model',
          commentary_provider=${hit.provider},
          commentary_model=${hit.model},
          commentary_status='done',
          commentary_generated_at=now()
        WHERE match_id=${ball.matchId} AND seq=${ball.seq}
      `);
      return hit.commentary;
    }
    const res = await generateBallCommentary(ball, service.router, 2800);
    if (res.source === 'model') {
      cache.set(event, { commentary: res.commentary, provider: res.provider, model: res.model });
      await db.execute(sql`
        UPDATE balls SET
          commentary=${res.commentary},
          commentary_source='model',
          commentary_provider=${res.provider},
          commentary_model=${res.model},
          commentary_status='done',
          commentary_generated_at=now()
        WHERE match_id=${ball.matchId} AND seq=${ball.seq}
      `);
      return res.commentary;
    }
    return undefined;
  };
}
