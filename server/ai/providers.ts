import type { AiRequest, AiResult, AiUsage, ProviderClient } from './types.js';

export function parseRetryAfterMs(header: string | null): number {
  if (!header) return 60_000;
  const trimmed = header.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.min(3_600_000, Math.max(1000, Math.ceil(Number(trimmed) * 1000)));
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) return Math.min(3_600_000, Math.max(1000, dateMs - Date.now()));
  return 60_000;
}

export function estimateTokens(req: AiRequest): number {
  if (req.estimatedTokens && req.estimatedTokens > 0) return Math.ceil(req.estimatedTokens);
  const inputChars = (req.system?.length ?? 0) + req.prompt.length;
  return Math.max(16, Math.ceil(inputChars / 4) + req.maxOutputTokens);
}

function safeLogFailure(provider: string, model: string, task: string, code: string) {
  console.warn(`[ai] provider=${provider} model=${model} task=${task} outcome=${code}`);
}

export function createGeminiProvider(fetchImpl: typeof fetch = fetch): ProviderClient {
  const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  return {
    name: 'gemini',
    model,
    kind: 'chat',
    configured: () => Boolean(process.env.GEMINI_API_KEY?.trim()),
    async generate(req: AiRequest): Promise<AiResult> {
      const key = process.env.GEMINI_API_KEY?.trim();
      const started = Date.now();
      if (!key) {
        return { outcome: 'unavailable', text: '', provider: 'gemini', model, latencyMs: 0, errorCode: 'missing_key' };
      }
      const timeoutMs = Math.max(250, req.deadlineMs);
      try {
        const body: Record<string, unknown> = {
          contents: [{ parts: [{ text: req.prompt }] }],
          generationConfig: {
            temperature: req.temperature ?? 0,
            maxOutputTokens: req.maxOutputTokens,
            ...(req.jsonMode ? { responseMimeType: 'application/json' } : {})
          }
        };
        if (req.system) body.systemInstruction = { parts: [{ text: req.system }] };

        const response = await fetchImpl(
          'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent',
          {
            method: 'POST',
            headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(timeoutMs)
          }
        );
        const latencyMs = Date.now() - started;
        if (response.status === 429) {
          const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
          safeLogFailure('gemini', model, req.task, 'http_429');
          return { outcome: 'throttled', text: '', provider: 'gemini', model, latencyMs, retryAfterMs, errorCode: 'http_429' };
        }
        if (!response.ok) {
          safeLogFailure('gemini', model, req.task, `http_${response.status}`);
          return { outcome: 'unavailable', text: '', provider: 'gemini', model, latencyMs, errorCode: `http_${response.status}` };
        }
        const data = (await response.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number };
        };
        const text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() ?? '';
        const usage: AiUsage | undefined = data.usageMetadata
          ? {
              promptTokens: Number(data.usageMetadata.promptTokenCount ?? 0),
              completionTokens: Number(data.usageMetadata.candidatesTokenCount ?? 0),
              totalTokens: Number(data.usageMetadata.totalTokenCount ?? 0)
            }
          : undefined;
        if (!text) return { outcome: 'invalid', text: '', provider: 'gemini', model, usage, latencyMs, errorCode: 'empty' };
        return { outcome: 'success', text, provider: 'gemini', model, usage, latencyMs };
      } catch (err) {
        const code = err instanceof Error && err.name === 'TimeoutError' ? 'timeout' : 'network';
        safeLogFailure('gemini', model, req.task, code);
        return { outcome: 'unavailable', text: '', provider: 'gemini', model, latencyMs: Date.now() - started, errorCode: code };
      }
    }
  };
}

function createOpenAiChatProvider(
  name: string,
  getBaseUrl: () => string | undefined,
  getApiKey: () => string | undefined,
  getModel: () => string,
  fetchImpl: typeof fetch = fetch
): ProviderClient {
  return {
    name,
    get model() {
      return getModel();
    },
    kind: 'chat',
    configured: () => {
      const base = getBaseUrl()?.trim();
      if (!base) return false;
      if (name === 'local') return true;
      return Boolean(getApiKey()?.trim() && getModel().trim());
    },
    async generate(req: AiRequest): Promise<AiResult> {
      const model = getModel();
      const base = getBaseUrl()?.trim()?.replace(/\/+$/, '');
      const key = getApiKey()?.trim();
      const started = Date.now();
      if (!base || (name !== 'local' && !key)) {
        return { outcome: 'unavailable', text: '', provider: name, model, latencyMs: 0, errorCode: 'not_configured' };
      }
      const messages: Array<{ role: string; content: string }> = [];
      if (req.system) messages.push({ role: 'system', content: req.system });
      messages.push({ role: 'user', content: req.prompt });
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (key) headers.Authorization = `Bearer ${key}`;
      try {
        const response = await fetchImpl(`${base}/chat/completions`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model,
            messages,
            temperature: req.temperature ?? 0,
            max_tokens: req.maxOutputTokens,
            ...(name === 'local' ? { cache_prompt: true } : {}),
            ...(req.jsonMode ? { response_format: { type: 'json_object' } } : {})
          }),
          signal: AbortSignal.timeout(Math.max(250, req.deadlineMs))
        });
        const latencyMs = Date.now() - started;
        if (response.status === 429) {
          const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
          safeLogFailure(name, model, req.task, 'http_429');
          return { outcome: 'throttled', text: '', provider: name, model, latencyMs, retryAfterMs, errorCode: 'http_429' };
        }
        if (!response.ok) {
          safeLogFailure(name, model, req.task, `http_${response.status}`);
          return { outcome: 'unavailable', text: '', provider: name, model, latencyMs, errorCode: `http_${response.status}` };
        }
        const data = (await response.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
        };
        const text = data.choices?.[0]?.message?.content?.trim() ?? '';
        const usage: AiUsage | undefined = data.usage
          ? {
              promptTokens: Number(data.usage.prompt_tokens ?? 0),
              completionTokens: Number(data.usage.completion_tokens ?? 0),
              totalTokens: Number(data.usage.total_tokens ?? 0)
            }
          : undefined;
        if (!text) return { outcome: 'invalid', text: '', provider: name, model, usage, latencyMs, errorCode: 'empty' };
        return { outcome: 'success', text, provider: name, model, usage, latencyMs };
      } catch (err) {
        const code = err instanceof Error && err.name === 'TimeoutError' ? 'timeout' : 'network';
        safeLogFailure(name, model, req.task, code);
        return { outcome: 'unavailable', text: '', provider: name, model, latencyMs: Date.now() - started, errorCode: code };
      }
    }
  };
}

export function createGroqProvider(fetchImpl: typeof fetch = fetch): ProviderClient {
  return createOpenAiChatProvider(
    'groq',
    () => process.env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1',
    () => process.env.GROQ_API_KEY,
    () => process.env.GROQ_MODEL || 'llama-3.1-8b-instant',
    fetchImpl
  );
}

export function createLocalLlamaProvider(fetchImpl: typeof fetch = fetch): ProviderClient {
  return createOpenAiChatProvider(
    'local',
    () => process.env.LOCAL_LLM_URL,
    () => process.env.LOCAL_LLM_API_KEY,
    () => process.env.LOCAL_LLM_MODEL || 'qwen2.5-1.5b-instruct-q4_k_m',
    fetchImpl
  );
}

export function createOpenAiModerationProvider(fetchImpl: typeof fetch = fetch): ProviderClient {
  const model = process.env.OPENAI_MODERATION_MODEL || 'omni-moderation-latest';
  return {
    name: 'openai',
    model,
    kind: 'moderation',
    configured: () => Boolean(process.env.OPENAI_API_KEY?.trim()),
    async generate(req: AiRequest): Promise<AiResult> {
      const key = process.env.OPENAI_API_KEY?.trim();
      const started = Date.now();
      if (!key) {
        return { outcome: 'unavailable', text: '', provider: 'openai', model, latencyMs: 0, errorCode: 'missing_key' };
      }
      try {
        const response = await fetchImpl('https://api.openai.com/v1/moderations', {
          method: 'POST',
          headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ model, input: req.prompt }),
          signal: AbortSignal.timeout(Math.max(250, req.deadlineMs))
        });
        const latencyMs = Date.now() - started;
        if (response.status === 429) {
          const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
          safeLogFailure('openai', model, req.task, 'http_429');
          return { outcome: 'throttled', text: '', provider: 'openai', model, latencyMs, retryAfterMs, errorCode: 'http_429' };
        }
        if (!response.ok) {
          safeLogFailure('openai', model, req.task, `http_${response.status}`);
          return { outcome: 'unavailable', text: '', provider: 'openai', model, latencyMs, errorCode: `http_${response.status}` };
        }
        const data = (await response.json()) as {
          results?: Array<{ flagged?: boolean; categories?: Record<string, boolean> }>;
        };
        const result = data.results?.[0];
        if (!result || typeof result.flagged !== 'boolean') {
          return { outcome: 'invalid', text: '', provider: 'openai', model, latencyMs, errorCode: 'bad_schema' };
        }
        return {
          outcome: 'success',
          text: result.flagged ? 'BLOCK' : 'SAFE',
          provider: 'openai',
          model,
          latencyMs,
          usage: {
            promptTokens: Math.max(1, Math.ceil(req.prompt.length / 4)),
            completionTokens: 1,
            totalTokens: Math.max(2, Math.ceil(req.prompt.length / 4) + 1)
          }
        };
      } catch (err) {
        const code = err instanceof Error && err.name === 'TimeoutError' ? 'timeout' : 'network';
        safeLogFailure('openai', model, req.task, code);
        return { outcome: 'unavailable', text: '', provider: 'openai', model, latencyMs: Date.now() - started, errorCode: code };
      }
    }
  };
}
