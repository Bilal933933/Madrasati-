/** دور معتمد في الطابور، مع وعد الطالب الذي ينتظره. */
export interface ScheduledTurn<Payload, Result> {
  sessionId: string;
  userId: number | undefined;
  payload: Payload;
  enqueuedAt: number;
  timer: NodeJS.Timeout | undefined;
  /** حجز مكان جلسة جديدة قبل إنشائها؛ يُحرَّر عند اكتمال الإنشاء أو فشله. */
  reserved: boolean;
  resolve: (value: Result) => void;
  reject: (error: unknown) => void;
}

export interface TurnLimits {
  queueTimeoutMs: number;
}

export interface CapacityView {
  reservedTotal: number;
  reservedForUser: number;
}

export interface TurnSchedulerDeps<Payload, Result> {
  /** هل يحتاج هذا الدور مكان جلسة جديدة؟ (لا توجد جلسة حيّة لمحادثته). */
  needsSlot(turn: ScheduledTurn<Payload, Result>): boolean;
  /** هل تسمح السعة الحالية ببدء الدور؟ `reserved` يشمل الأدوار المحجوزة. */
  canStart(
    turn: ScheduledTurn<Payload, Result>,
    reserved: CapacityView,
  ): boolean;
  /** يبدأ التنفيذ فعليًا، وعلى المنفّذ إبلاغ `finish` عند الانتهاء. */
  run(turn: ScheduledTurn<Payload, Result>): void;
  /** يُستدعى عند انتهاء مهلة الانتظار، ويعيد الخطأ الذي يُرسل للطالب. */
  onTimeout(turn: ScheduledTurn<Payload, Result>): Error;
}

/**
 * طابور الأدوار: ترتيب وصول، دور واحد لكل محادثة، سقف حجز للجلسات الجديدة،
 * مهلة انتظار، وإغلاق لطيف. لا يعرف DSH ولا الحفظ.
 */
export class TurnScheduler<Payload, Result> {
  private readonly queue: ScheduledTurn<Payload, Result>[] = [];
  private readonly running = new Map<string, ScheduledTurn<Payload, Result>>();
  private readonly reservedByUser = new Map<number, number>();
  private reservedTotal = 0;
  private closed = false;

  constructor(private readonly deps: TurnSchedulerDeps<Payload, Result>) {}

  get activeCount(): number {
    return this.running.size;
  }

  get waitingCount(): number {
    return this.queue.length;
  }

  get oldestWaitMs(): number {
    if (this.queue.length === 0) return 0;
    return Date.now() - Math.min(...this.queue.map((turn) => turn.enqueuedAt));
  }

  isRunning(sessionId: string): boolean {
    return this.running.has(sessionId);
  }

  pendingForUser(userId: number): number {
    let count = 0;
    for (const turn of this.queue) {
      if (turn.userId === userId) count += 1;
    }
    for (const turn of this.running.values()) {
      if (turn.userId === userId) count += 1;
    }
    return count;
  }

  enqueue(turn: ScheduledTurn<Payload, Result>, limits: TurnLimits): void {
    if (this.closed) throw new Error('turn scheduler is closed');
    turn.enqueuedAt = Date.now();
    turn.timer = setTimeout(() => this.expire(turn), limits.queueTimeoutMs);
    turn.timer.unref();
    this.queue.push(turn);
    this.pump();
  }

  /** يُستدعى بعد إنشاء الجلسة أو فشل إنشائها، ليصحّ حساب السعة للباقين. */
  release(turn: ScheduledTurn<Payload, Result>): void {
    if (!turn.reserved) return;
    turn.reserved = false;
    this.reservedTotal = Math.max(0, this.reservedTotal - 1);
    if (turn.userId === undefined) return;

    const next = (this.reservedByUser.get(turn.userId) ?? 1) - 1;
    if (next <= 0) this.reservedByUser.delete(turn.userId);
    else this.reservedByUser.set(turn.userId, next);
  }

  /** إنهاء دور (نجاحًا أو فشلًا): تحرير الحجز، إخراجه من الجاري، ومحاولة بدء التالي. */
  finish(turn: ScheduledTurn<Payload, Result>): void {
    this.release(turn);
    this.running.delete(turn.sessionId);
    this.pump();
  }

  /** رفض كل المنتظرين لمحادثة محذوفة؛ الدور الجاري يوقفه إغلاق الجلسة. */
  cancelForSession(sessionId: string, error: Error): number {
    let rejected = 0;
    for (let index = this.queue.length - 1; index >= 0; index -= 1) {
      const turn = this.queue[index];
      if (turn === undefined || turn.sessionId !== sessionId) continue;
      this.queue.splice(index, 1);
      if (turn.timer !== undefined) clearTimeout(turn.timer);
      turn.reject(error);
      rejected += 1;
    }
    return rejected;
  }

  /** إغلاق: لا بدء جديد، ورفض كل المنتظرين. يعيد عددهم. */
  drain(error: Error): number {
    this.closed = true;
    const waiting = this.queue.splice(0);
    for (const turn of waiting) {
      if (turn.timer !== undefined) clearTimeout(turn.timer);
      turn.reject(error);
    }
    return waiting.length;
  }

  async waitForIdle(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (this.running.size > 0 && Date.now() < deadline) {
      await new Promise<void>((resolveWait) => {
        const timer = setTimeout(resolveWait, 25);
        timer.unref();
      });
    }
  }

  private pump(): void {
    if (this.closed) return;

    while (true) {
      const index = this.queue.findIndex(
        (turn) =>
          !this.running.has(turn.sessionId) &&
          this.deps.canStart(turn, this.capacityFor(turn.userId)),
      );
      if (index === -1) return;

      const [turn] = this.queue.splice(index, 1);
      this.start(turn);
    }
  }

  private start(turn: ScheduledTurn<Payload, Result>): void {
    if (turn.timer !== undefined) {
      clearTimeout(turn.timer);
      turn.timer = undefined;
    }

    if (this.deps.needsSlot(turn)) {
      turn.reserved = true;
      this.reservedTotal += 1;
      if (turn.userId !== undefined) {
        this.reservedByUser.set(
          turn.userId,
          (this.reservedByUser.get(turn.userId) ?? 0) + 1,
        );
      }
    }

    this.running.set(turn.sessionId, turn);
    try {
      this.deps.run(turn);
    } catch (error) {
      turn.reject(error);
      this.finish(turn);
    }
  }

  private expire(turn: ScheduledTurn<Payload, Result>): void {
    const index = this.queue.indexOf(turn);
    if (index === -1) return;
    this.queue.splice(index, 1);
    turn.reject(this.deps.onTimeout(turn));
    this.pump();
  }

  private capacityFor(userId: number | undefined): CapacityView {
    return {
      reservedTotal: this.reservedTotal,
      reservedForUser:
        userId === undefined ? 0 : (this.reservedByUser.get(userId) ?? 0),
    };
  }
}
