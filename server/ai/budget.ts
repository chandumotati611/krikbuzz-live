import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import type { AiBudget, AiTask, LimitScope, ReserveRequest, ReserveResult } from './types.js';

function intEnv(name: string, fallback: number) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

export function loadLimitScopes(): Record<string, LimitScope> {
  const localModel = process.env.LOCAL_LLM_MODEL || 'qwen2.5-0.5b-instruct-q4_k_m';
  const groqModel = process.env.GROQ_MODEL || 'llama-3.1-8b-instant';
  const openaiModel = process.env.OPENAI_MODERATION_MODEL || 'omni-moderation-latest';
  const geminiModel = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  return {
    local: {
      provider: 'local',
      model: localModel,
      rpm: intEnv('LOCAL_LLM_RPM', 60),
      rpd: intEnv('LOCAL_LLM_RPD', 100_000),
      tpm: intEnv('LOCAL_LLM_TPM', 100_000),
      tpd: intEnv('LOCAL_LLM_TPD', 20_000_000)
    },
    groq: {
      provider: 'groq',
      model: groqModel,
      rpm: intEnv('GROQ_RPM', 30),
      rpd: intEnv('GROQ_RPD', 1000),
      tpm: intEnv('GROQ_TPM', 6000),
      tpd: intEnv('GROQ_TPD', 500_000)
    },
    openai: {
      provider: 'openai',
      model: openaiModel,
      rpm: intEnv('OPENAI_MOD_RPM', 60),
      rpd: intEnv('OPENAI_MOD_RPD', 10_000),
      tpm: intEnv('OPENAI_MOD_TPM', 100_000),
      tpd: intEnv('OPENAI_MOD_TPD', 2_000_000)
    },
    gemini: {
      provider: 'gemini',
      model: geminiModel,
      rpm: intEnv('GEMINI_RPM', intEnv('AI_RPM', 5)),
      rpd: intEnv('GEMINI_RPD', intEnv('AI_RPD', 100)),
      tpm: intEnv('GEMINI_TPM', 250_000),
      tpd: intEnv('GEMINI_TPD', 1_000_000)
    }
  };
}

export function getScope(provider: string, model: string, overrides?: Record<string, Partial<LimitScope>>): LimitScope {
  const base = loadLimitScopes()[provider] ?? {
    provider,
    model,
    rpm: intEnv('AI_RPM', 5),
    rpd: intEnv('AI_RPD', 100),
    tpm: intEnv('AI_TPM', 100_000),
    tpd: intEnv('AI_TPD', 1_000_000)
  };
  return { ...base, ...(overrides?.[provider] ?? {}), provider, model };
}

function backgroundCaps(task: AiTask, scope: LimitScope) {
  if (task === 'summary') {
    const summaryRpd = Math.min(scope.rpd, intEnv('AI_SUMMARY_RPD', Math.max(1, Math.floor(scope.rpd / 5))));
    const summaryRpm = Math.max(1, Math.ceil(scope.rpm / 3));
    return { rpm: summaryRpm, rpd: summaryRpd };
  }
  if (task === 'commentary') {
    const maxDaily = intEnv('MAX_DAILY_COMMENTARY_CALLS', scope.provider === 'local' ? scope.rpd : 150);
    const reserveInteractive = scope.provider === 'local' ? 0 : Math.max(1, Math.floor(scope.rpd * 0.2));
    const commRpd = Math.max(0, Math.min(maxDaily, scope.rpd - reserveInteractive));
    const commRpm = scope.provider === 'local' ? scope.rpm : Math.max(1, Math.floor(scope.rpm * 0.7));
    return { rpm: commRpm, rpd: commRpd };
  }
  return null;
}

const REDIS_RESERVE_SCRIPT = `
  local reqKey = KEYS[1]
  local tokKey = KEYS[2]
  local taskKey = KEYS[3]
  local backoffKey = KEYS[4]
  local viewerKey = KEYS[5]

  local now = tonumber(ARGV[1])
  local id = ARGV[2]
  local estTok = tonumber(ARGV[3])
  local rpm = tonumber(ARGV[4])
  local rpd = tonumber(ARGV[5])
  local tpm = tonumber(ARGV[6])
  local tpd = tonumber(ARGV[7])
  local taskRpm = tonumber(ARGV[8])
  local taskRpd = tonumber(ARGV[9])
  local requireViewer = ARGV[10] == '1'
  local watching = ARGV[11] == '1'

  if redis.call('EXISTS', backoffKey) == 1 then return {0, 'backoff'} end
  if requireViewer and not watching and redis.call('EXISTS', viewerKey) == 0 then return {0, 'no_viewer'} end

  redis.call('ZREMRANGEBYSCORE', reqKey, '-inf', now - 86400000)
  redis.call('ZREMRANGEBYSCORE', tokKey, '-inf', now - 86400000)

  local dayReqs = redis.call('ZCARD', reqKey)
  local minReqs = redis.call('ZCOUNT', reqKey, now - 60000, '+inf')
  if minReqs >= rpm then return {0, 'rpm'} end
  if dayReqs >= rpd then return {0, 'rpd'} end

  if taskRpm >= 0 then
    redis.call('ZREMRANGEBYSCORE', taskKey, '-inf', now - 86400000)
    local taskMin = redis.call('ZCOUNT', taskKey, now - 60000, '+inf')
    local taskDay = redis.call('ZCARD', taskKey)
    if taskMin >= taskRpm then return {0, 'rpm'} end
    if taskDay >= taskRpd then return {0, 'rpd'} end
  end

  local dayEntries = redis.call('ZRANGEBYSCORE', tokKey, now - 86400000, '+inf')
  local minTok = 0
  local dayTok = 0
  for _, member in ipairs(dayEntries) do
    local sep = string.find(member, ':')
    local t = tonumber(string.sub(member, 1, sep - 1)) or 0
    dayTok = dayTok + t
  end
  local minEntries = redis.call('ZRANGEBYSCORE', tokKey, now - 60000, '+inf')
  for _, member in ipairs(minEntries) do
    local sep = string.find(member, ':')
    local t = tonumber(string.sub(member, 1, sep - 1)) or 0
    minTok = minTok + t
  end

  if minTok + estTok > tpm then return {0, 'tpm'} end
  if dayTok + estTok > tpd then return {0, 'tpd'} end

  redis.call('ZADD', reqKey, now, id)
  redis.call('PEXPIRE', reqKey, 86400000)
  redis.call('ZADD', tokKey, now, tostring(estTok) .. ':' .. id)
  redis.call('PEXPIRE', tokKey, 86400000)
  if taskRpm >= 0 then
    redis.call('ZADD', taskKey, now, id)
    redis.call('PEXPIRE', taskKey, 86400000)
  end
  return {1, 'ok'}
`;

// Reconcile reserved token estimate with actual provider usage without ever refunding requests.
const REDIS_RECONCILE_SCRIPT = `
  local tokKey = KEYS[1]
  local id = ARGV[1]
  local estMember = ARGV[2]
  local actualTok = tonumber(ARGV[3])
  local now = tonumber(ARGV[4])
  if actualTok <= 0 then return 0 end
  local score = redis.call('ZSCORE', tokKey, estMember)
  if not score then return 0 end
  local estTok = tonumber(string.sub(estMember, 1, string.find(estMember, ':') - 1)) or 0
  -- Only adjust upward or down to actual observed usage; never erase the request record.
  if actualTok == estTok then return 0 end
  redis.call('ZREM', tokKey, estMember)
  redis.call('ZADD', tokKey, tonumber(score) or now, tostring(actualTok) .. ':' .. id)
  redis.call('PEXPIRE', tokKey, 86400000)
  return 1
`;

export function createRedisBudget(
  redis: Redis,
  isWatching: () => boolean,
  overrides?: Record<string, Partial<LimitScope>>
): AiBudget {
  const prefix = (provider: string, model: string) =>
    `krikbuzz:ai:v2:${provider}:${model.replace(/[^a-zA-Z0-9._-]/g, '_')}`;

  return {
    async reserve(req: ReserveRequest): Promise<ReserveResult> {
      const scope = getScope(req.provider, req.model, overrides);
      const est = Math.max(1, Math.ceil(req.estimatedTokens));
      const base = prefix(req.provider, req.model);
      const caps = backgroundCaps(req.task, scope);
      const id = randomUUID();
      try {
        const res = (await redis.eval(
          REDIS_RESERVE_SCRIPT,
          5,
          `${base}:req`,
          `${base}:tok`,
          `${base}:task:${req.task}`,
          `${base}:backoff`,
          'krikbuzz:viewer',
          Date.now(),
          id,
          est,
          scope.rpm,
          scope.rpd,
          scope.tpm,
          scope.tpd,
          caps ? caps.rpm : -1,
          caps ? caps.rpd : -1,
          req.requireViewer ? '1' : '0',
          (req.watching ?? isWatching()) ? '1' : '0'
        )) as [number, string];
        if (res?.[0] === 1) return { allowed: true, reservationId: id, estimatedTokens: est };
        return {
          allowed: false,
          estimatedTokens: est,
          reason: (res?.[1] as ReserveResult['reason']) || 'rpd'
        };
      } catch {
        return { allowed: false, estimatedTokens: est, reason: 'error' };
      }
    },
    async reconcile(req: ReserveRequest, reservationId: string, actualTokens?: number) {
      if (!actualTokens || actualTokens <= 0) return;
      const base = prefix(req.provider, req.model);
      const estMember = `${Math.max(1, Math.ceil(req.estimatedTokens))}:${reservationId}`;
      await redis
        .eval(REDIS_RECONCILE_SCRIPT, 1, `${base}:tok`, reservationId, estMember, Math.ceil(actualTokens), Date.now())
        .catch(() => {});
    },
    async setBackoff(provider: string, model: string, retryAfterMs: number) {
      const ms = Math.max(1000, Math.min(3_600_000, Math.ceil(retryAfterMs)));
      await redis.set(`${prefix(provider, model)}:backoff`, '1', 'PX', ms).catch(() => {});
    },
    async isBackedOff(provider: string, model: string) {
      try {
        return (await redis.exists(`${prefix(provider, model)}:backoff`)) === 1;
      } catch {
        return false;
      }
    }
  };
}

type MemoryEntry = { ts: number; id: string; tokens: number };

export function createMemoryBudget(
  isWatching: () => boolean = () => true,
  overrides?: Record<string, Partial<LimitScope>>,
  clock: () => number = () => Date.now()
): AiBudget {
  const reqs = new Map<string, number[]>();
  const toks = new Map<string, MemoryEntry[]>();
  const taskReqs = new Map<string, number[]>();
  const backoffs = new Map<string, number>();

  const key = (provider: string, model: string) => `${provider}:${model}`;
  const pruneTs = (list: number[], now: number) => list.filter(t => t > now - 86_400_000);
  const pruneTok = (list: MemoryEntry[], now: number) => list.filter(e => e.ts > now - 86_400_000);

  return {
    async reserve(req: ReserveRequest): Promise<ReserveResult> {
      const now = clock();
      const k = key(req.provider, req.model);
      const est = Math.max(1, Math.ceil(req.estimatedTokens));
      if ((backoffs.get(k) ?? 0) > now) return { allowed: false, estimatedTokens: est, reason: 'backoff' };
      if (req.requireViewer && !(req.watching ?? isWatching())) {
        return { allowed: false, estimatedTokens: est, reason: 'no_viewer' };
      }

      const scope = getScope(req.provider, req.model, overrides);
      const rList = pruneTs(reqs.get(k) ?? [], now);
      const tList = pruneTok(toks.get(k) ?? [], now);
      reqs.set(k, rList);
      toks.set(k, tList);

      const minReqs = rList.filter(t => t > now - 60_000).length;
      if (minReqs >= scope.rpm) return { allowed: false, estimatedTokens: est, reason: 'rpm' };
      if (rList.length >= scope.rpd) return { allowed: false, estimatedTokens: est, reason: 'rpd' };

      const caps = backgroundCaps(req.task, scope);
      const tk = `${k}:${req.task}`;
      const trList = pruneTs(taskReqs.get(tk) ?? [], now);
      taskReqs.set(tk, trList);
      if (caps) {
        if (trList.filter(t => t > now - 60_000).length >= caps.rpm) {
          return { allowed: false, estimatedTokens: est, reason: 'rpm' };
        }
        if (trList.length >= caps.rpd) return { allowed: false, estimatedTokens: est, reason: 'rpd' };
      }

      const dayTok = tList.reduce((sum, e) => sum + e.tokens, 0);
      const minTok = tList.filter(e => e.ts > now - 60_000).reduce((sum, e) => sum + e.tokens, 0);
      if (minTok + est > scope.tpm) return { allowed: false, estimatedTokens: est, reason: 'tpm' };
      if (dayTok + est > scope.tpd) return { allowed: false, estimatedTokens: est, reason: 'tpd' };

      const id = randomUUID();
      rList.push(now);
      tList.push({ ts: now, id, tokens: est });
      if (caps) trList.push(now);
      return { allowed: true, reservationId: id, estimatedTokens: est };
    },
    async reconcile(req: ReserveRequest, reservationId: string, actualTokens?: number) {
      if (!actualTokens || actualTokens <= 0) return;
      const list = toks.get(key(req.provider, req.model));
      const found = list?.find(e => e.id === reservationId);
      if (found) found.tokens = Math.ceil(actualTokens);
    },
    async setBackoff(provider: string, model: string, retryAfterMs: number) {
      const ms = Math.max(1000, Math.min(3_600_000, Math.ceil(retryAfterMs)));
      backoffs.set(key(provider, model), clock() + ms);
    },
    async isBackedOff(provider: string, model: string) {
      return (backoffs.get(key(provider, model)) ?? 0) > clock();
    }
  };
}
