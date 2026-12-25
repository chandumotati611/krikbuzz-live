export type AiTask = 'commentary' | 'chat' | 'ask' | 'summary';

export type AiOutcome =
  | 'success'
  | 'throttled'
  | 'unavailable'
  | 'invalid'
  | 'budget_exhausted'
  | 'skipped';

export type AiUsage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
};

export type AiRequest = {
  task: AiTask;
  prompt: string;
  system?: string;
  maxOutputTokens: number;
  estimatedTokens?: number;
  deadlineMs: number;
  temperature?: number;
  jsonMode?: boolean;
};

export type AiResult = {
  outcome: AiOutcome;
  text: string;
  provider: string;
  model: string;
  usage?: AiUsage;
  latencyMs: number;
  retryAfterMs?: number;
  errorCode?: string;
};

export interface ProviderClient {
  readonly name: string;
  readonly model: string;
  readonly kind?: 'chat' | 'moderation';
  configured(): boolean;
  generate(req: AiRequest): Promise<AiResult>;
}

export type LimitScope = {
  provider: string;
  model: string;
  rpm: number;
  rpd: number;
  tpm: number;
  tpd: number;
};

export type ReserveRequest = {
  task: AiTask;
  provider: string;
  model: string;
  estimatedTokens: number;
  watching?: boolean;
  requireViewer?: boolean;
};

export type ReserveResult = {
  allowed: boolean;
  reservationId?: string;
  estimatedTokens: number;
  reason?: 'no_viewer' | 'rpm' | 'rpd' | 'tpm' | 'tpd' | 'backoff' | 'error';
};

export interface AiBudget {
  reserve(req: ReserveRequest): Promise<ReserveResult>;
  reconcile(req: ReserveRequest, reservationId: string, actualTokens?: number): Promise<void>;
  setBackoff(provider: string, model: string, retryAfterMs: number): Promise<void>;
  isBackedOff(provider: string, model: string): Promise<boolean>;
}

export type CommentarySource = 'model' | 'cached_model' | 'template';
export type CommentaryStatus = 'pending' | 'processing' | 'done' | 'fallback' | 'expired';

export type ModerationDecision = {
  allowed: boolean | null;
  reason: 'ok' | 'local_filter' | 'provider_block' | 'provider_safe' | 'cache_hit' | 'unavailable';
  provider: string;
  model: string;
  latencyMs: number;
};

export type SummaryRecap = {
  seq: number;
  loop: number;
  innings: number;
  score: { runs: number; wickets: number; overs: string; runRate?: number; legalBalls?: number };
  highlights: string[];
  source: 'model' | 'template';
  provider: string;
  model: string;
  generatedAt: string;
};
