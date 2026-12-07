/** لقطة مقاييس مجمّعة، بلا معرّفات طلاب أو محادثات. */
export interface AgentRuntimeMetrics {
  enabled: boolean;
  draining: boolean;
  sessions: { live: number; busy: number; max: number };
  queue: {
    active: number;
    waiting: number;
    limit: number;
    oldestWaitMs: number;
  };
  totals: {
    prompts: number;
    completed: number;
    failed: number;
    rejected: number;
    timedOut: number;
    sessionsCreated: number;
    sessionsEvicted: number;
    /** مرات الانتقال إلى موديل بديل بعد استنفاد حصة المزوّد. */
    modelFallbacks: number;
  };
  latencyMs: { promptAverage: number; queueWaitAverage: number };
  uptimeMs: number;
}

export interface MetricsSnapshotInput {
  enabled: boolean;
  draining: boolean;
  liveSessions: number;
  busySessions: number;
  maxSessions: number;
  activeTurns: number;
  waitingTurns: number;
  queueLimit: number;
  oldestWaitMs: number;
  uptimeMs: number;
}

/**
 * عدّادات التشغيل. تُفصل عن الخدمة حتى لا تختلط سياسة الطابور بالإحصاء،
 * وتبقى كل الزيادات في مكان واحد يسهل تدقيقه.
 */
export class RuntimeCounters {
  prompts = 0;
  completed = 0;
  failed = 0;
  rejected = 0;
  timedOut = 0;
  sessionsCreated = 0;
  sessionsEvicted = 0;
  modelFallbacks = 0;
  private promptMs = 0;
  private promptSamples = 0;
  private queueMs = 0;
  private queueSamples = 0;

  recordQueueWait(ms: number): void {
    this.queueMs += ms;
    this.queueSamples += 1;
  }

  recordPrompt(ms: number): void {
    this.promptMs += ms;
    this.promptSamples += 1;
  }

  snapshot(input: MetricsSnapshotInput): AgentRuntimeMetrics {
    return {
      enabled: input.enabled,
      draining: input.draining,
      sessions: {
        live: input.liveSessions,
        busy: input.busySessions,
        max: input.maxSessions,
      },
      queue: {
        active: input.activeTurns,
        waiting: input.waitingTurns,
        limit: input.queueLimit,
        oldestWaitMs: input.oldestWaitMs,
      },
      totals: {
        prompts: this.prompts,
        completed: this.completed,
        failed: this.failed,
        rejected: this.rejected,
        timedOut: this.timedOut,
        sessionsCreated: this.sessionsCreated,
        sessionsEvicted: this.sessionsEvicted,
        modelFallbacks: this.modelFallbacks,
      },
      latencyMs: {
        promptAverage: average(this.promptMs, this.promptSamples),
        queueWaitAverage: average(this.queueMs, this.queueSamples),
      },
      uptimeMs: input.uptimeMs,
    };
  }
}

function average(total: number, samples: number): number {
  return samples === 0 ? 0 : Math.round(total / samples);
}
