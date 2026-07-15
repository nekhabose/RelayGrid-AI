import pino from 'pino';
import type { Logger } from '@relaygrid/contracts';

/** Structured JSON logger (pino) implementing the Logger port. */
export function createLogger(options?: { level?: string; base?: Record<string, unknown> }): Logger {
  const root = pino({
    level: options?.level ?? process.env.LOG_LEVEL ?? 'info',
    base: options?.base ?? {},
    formatters: { level: (label) => ({ level: label }) },
  });

  const wrap = (instance: pino.Logger): Logger => ({
    debug: (msg, fields) => instance.debug(fields ?? {}, msg),
    info: (msg, fields) => instance.info(fields ?? {}, msg),
    warn: (msg, fields) => instance.warn(fields ?? {}, msg),
    error: (msg, fields) => instance.error(fields ?? {}, msg),
    child: (fields) => wrap(instance.child(fields)),
  });

  return wrap(root);
}
