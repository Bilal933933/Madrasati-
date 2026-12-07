import { join } from 'node:path';
import { AppError } from '../../shared/common/errors/app-error.js';
import { ErrorCode } from '../../shared/common/errors/error-codes.js';
import type { StudentProfileContext } from '../../shared/student-context/context.types.js';
import { DshSession, type DshSessionConfig } from './dsh-session.js';
import type { ProviderRoute, RuntimeSettings } from './runtime-settings.js';

export interface Entry {
  session: DshSession;
  /** المسار (مفتاح + موديل) الذي تعمل به هذه الجلسة الآن — يُغيَّر عند التبديل. */
  route: ProviderRoute;
  userId: number | undefined;
  busy: boolean;
  lastUsed: number;
  studentProfile: StudentProfileContext | null;
  studentContextSent: boolean;
}

export type CreateSession = (config: DshSessionConfig) => DshSession;

/**
 * مالك عمليات DSH الحيّة: إنشاء، إخلاء، وتنظيف. لا يعرف الطابور ولا المقاييس،
 * فيبقى حساب السعة هنا وحده.
 */
export class SessionPool {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly createSession: CreateSession) {}

  get size(): number {
    return this.entries.size;
  }

  get(sessionId: string): Entry | undefined {
    return this.entries.get(sessionId);
  }

  has(sessionId: string): boolean {
    return this.entries.has(sessionId);
  }

  busyCount(): number {
    let count = 0;
    for (const entry of this.entries.values()) {
      if (entry.busy) count += 1;
    }
    return count;
  }

  localSessions(): Map<string, Entry> {
    return this.entries;
  }

  /** يفكّ مكانًا لجلسة جديدة: يفضّل جلسة الطالب الخاملة، ثم الأقدم خمولًا عامًا. */
  async makeRoom(settings: RuntimeSettings, userId?: number): Promise<number> {
    let evicted = 0;

    if (userId !== undefined) {
      const mine = this.byUser(userId);
      if (mine.length >= settings.maxSessionsPerUser) {
        const idle = this.oldestIdle(mine);
        if (idle === undefined) {
          throw new AppError({
            code: ErrorCode.RATE_LIMIT,
            status: 429,
            userMessage:
              'وصلت للحد الأقصى من المحادثات المتزامنة. أنهِ إحداها أولًا.',
            details: {
              userId,
              maxSessionsPerUser: settings.maxSessionsPerUser,
            },
          });
        }
        if (await this.evict(idle[0])) evicted += 1;
      }
    }

    if (this.entries.size >= settings.maxSessions) {
      const idle = this.oldestIdle([...this.entries.entries()]);
      if (idle === undefined) {
        throw new AppError({
          code: ErrorCode.INTERNAL,
          status: 503,
          userMessage: 'المساعد مشغول بالحد الأقصى. حاول بعد قليل.',
          details: {
            sessions: this.entries.size,
            maxSessions: settings.maxSessions,
          },
        });
      }
      if (await this.evict(idle[0])) evicted += 1;
    }

    return evicted;
  }

  create(
    settings: RuntimeSettings,
    sessionId: string,
    userId: number | undefined,
    route: ProviderRoute,
  ): Entry {
    const entry: Entry = {
      session: this.createSession(this.configFor(settings, sessionId, route)),
      route,
      userId,
      busy: false,
      lastUsed: Date.now(),
      studentProfile: null,
      studentContextSent: false,
    };
    this.entries.set(sessionId, entry);
    return entry;
  }

  /**
   * يستبدل عملية الجلسة بأخرى على مسار آخر (مفتاح و/أو موديل). التاريخ محفوظ
   * لدى DSH، فاستئناف الجلسة نفسها يكمل المحادثة؛ والمسار يُختار عند
   * `initialize` فقط.
   */
  rotate(
    entry: Entry,
    settings: RuntimeSettings,
    sessionId: string,
    route: ProviderRoute,
  ): void {
    entry.session = this.createSession(
      this.configFor(settings, sessionId, route),
    );
    entry.route = route;
  }

  private configFor(
    settings: RuntimeSettings,
    sessionId: string,
    route: ProviderRoute,
  ): DshSessionConfig {
    return {
      sessionId,
      nodePath: process.execPath,
      binPath: settings.binPath,
      profile: settings.profile,
      dshHome: settings.dshHome,
      agentsHome: settings.agentsHome,
      workDir: join(settings.workRoot, sessionId),
      provider: settings.provider,
      model: route.model,
      permissionMode: settings.permissionMode,
      baseUrl: settings.baseUrl,
      apiKey: settings.apiKey,
      googleApiKey: route.apiKey,
      promptTimeoutMs: settings.promptTimeoutMs,
    };
  }

  /** إغلاق محادثة محددة (حذف/إيقاف يدوي) دون عدّه إخلاءً للسعة. */
  async close(sessionId: string): Promise<boolean> {
    return this.evict(sessionId);
  }

  async stopAll(): Promise<void> {
    const entries = [...this.entries.values()];
    this.entries.clear();
    await Promise.all(entries.map((entry) => entry.session.stop()));
  }

  async sweepIdle(
    idleMs: number,
    isRunning: (sessionId: string) => boolean,
    onClose: (sessionId: string) => void,
  ): Promise<void> {
    const now = Date.now();
    for (const [sessionId, entry] of this.entries) {
      if (entry.busy || isRunning(sessionId)) continue;
      if (now - entry.lastUsed < idleMs) continue;
      this.entries.delete(sessionId);
      onClose(sessionId);
      await entry.session.stop();
    }
  }

  private byUser(userId: number): Array<[string, Entry]> {
    return [...this.entries.entries()].filter(
      ([, entry]) => entry.userId === userId,
    );
  }

  private oldestIdle(
    entries: Array<[string, Entry]>,
  ): [string, Entry] | undefined {
    return entries
      .filter(([, entry]) => !entry.busy)
      .sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
  }

  private async evict(sessionId: string): Promise<boolean> {
    const entry = this.entries.get(sessionId);
    if (entry === undefined) return false;
    // الحذف قبل الانتظار: لا يرى طلب آخر حجمًا قديمًا أثناء إغلاق العملية.
    this.entries.delete(sessionId);
    await entry.session.stop();
    return true;
  }
}
