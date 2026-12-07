import { AppError } from '../../shared/common/errors/app-error.js';
import { ErrorCode } from '../../shared/common/errors/error-codes.js';

/** معرّف جلسة DSH يُشتق من `threadId` على الخادم، ولا يُقبل من العميل. */
export function sessionIdForThread(threadId: number | bigint | string): string {
  const value = String(threadId);
  if (!/^[1-9]\d*$/.test(value)) {
    throw new AppError({
      code: ErrorCode.INTERNAL,
      status: 500,
      userMessage: 'تعذّر تحديد جلسة المحادثة.',
      details: { threadId: value },
    });
  }
  return `thread-${value}`;
}
