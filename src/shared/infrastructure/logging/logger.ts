/**
 * Winston-based structured logging module.
 *
 * This is the Infrastructure implementation of the ILogger port.
 *
 * Features:
 * - JSON format in production (for ELK/CloudWatch/Datadog)
 * - Pretty colored output in development
 * - Log levels controlled by LOG_LEVEL env var
 * - Category-based logging for filtering
 * - Secrets masked in the message, the error, its stack and every field (#269, `redact.ts`)
 */

// First: LOG_LEVEL and NODE_ENV from .env.local / .env are read below when the logger is created (FT-165)
import '../config/loadEnvironment';
import winston from 'winston';
import { LogCategory, type LogCategoryType, type ILogger } from '../../domain/ports/Logger';
import { redactContext, redactText } from './redact';
import { currentRequestContext } from './requestContext';
import { logShipping } from './logShipping';

// Re-export from domain for backward compatibility
export { LogCategory, type LogCategoryType, type ILogger };

/**
 * Development format - colorized, human-readable
 */
/** A field of a log line as the console shows it: a string as it is, anything else as JSON — never «[object Object]». */
function text(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof Error) return value.stack ?? value.message;
  return JSON.stringify(value) ?? String(value);
}

const devFormat = winston.format.combine(
  winston.format.timestamp({ format: 'HH:mm:ss' }),
  winston.format.colorize(),
  winston.format.printf(({ level, message, timestamp, category, error, stack, ...meta }) => {
    const cat = category ? `[${text(category)}]` : '';
    const metaStr = Object.keys(meta).length ? ` ${JSON.stringify(meta)}` : '';
    const errorStr = stack ? `\n${text(stack)}` : error ? `\n${text(error)}` : '';
    return `${text(timestamp)} ${level} ${cat} ${text(message)}${metaStr}${errorStr}`;
  })
);

/**
 * Production format - JSON for log aggregation
 */
const prodFormat = winston.format.combine(
  winston.format.timestamp(),
  winston.format.errors({ stack: true }),
  winston.format.json()
);

/**
 * Determine log level from environment
 */
function getLogLevel(): string {
  const level = process.env.LOG_LEVEL?.toLowerCase();
  if (level && ['error', 'warn', 'info', 'debug'].includes(level)) {
    return level;
  }
  return process.env.NODE_ENV === 'production' ? 'info' : 'debug';
}

/**
 * Keep Jest output focused on assertion failures. Production/development logging
 * stays unchanged unless TEST_LOGS=true is explicitly set for debugging tests.
 */
function isTestLoggingDisabled(): boolean {
  return process.env.NODE_ENV === 'test' && process.env.TEST_LOGS !== 'true';
}

/**
 * Main Winston logger instance
 */
/** Better Stack Logs (#705) when its token is set; null otherwise. */
const shipping = logShipping();

const winstonLogger = winston.createLogger({
  level: getLogLevel(),
  format: process.env.NODE_ENV === 'production' ? prodFormat : devFormat,
  transports: [new winston.transports.Console(), ...(shipping ? [shipping.transport] : [])],
  silent: isTestLoggingDisabled(),
  // Prevent unhandled rejections from crashing the app
  exitOnError: false,
});

/** An error's message or stack, masked; a value that is not text stays out, as before. */
function redactedOrNothing(text: unknown): string | undefined {
  return typeof text === 'string' ? redactText(text) : undefined;
}

/** The id of the request being handled, for every line written inside it (#701); nothing outside a request. */
function requestFields(): { requestId?: string } {
  const context = currentRequestContext();
  return context ? { requestId: context.requestId } : {};
}

/**
 * What an `error` line hands to the error sinks (#702, #704): the same masked text the journal gets, and the error itself
 * for its stack. A sink never gets the line's context — that is where a caller may have put more than it should.
 */
export interface ErrorLogEntry {
  category: string;
  /** The line's message, masked. */
  message: string;
  error?: Error | null;
  /** The error's message, masked. */
  errorMessage?: string;
  requestId?: string;
}

export type ErrorSink = (entry: ErrorLogEntry) => void;

const errorSinks = new Map<string, ErrorSink>();

/**
 * Registers a sink for `error` lines under a name (a second one under the same name replaces it); null removes it. A
 * sink that throws is ignored, and a line written while sinks run reaches none of them — a failed alert that logs its
 * failure never calls itself.
 */
export function setErrorSink(name: string, sink: ErrorSink | null): void {
  if (sink) errorSinks.set(name, sink);
  else errorSinks.delete(name);
}

let inSinks = false;

function toSinks(entry: ErrorLogEntry): void {
  if (inSinks || errorSinks.size === 0) return;
  inSinks = true;
  try {
    for (const sink of errorSinks.values()) {
      try {
        sink(entry);
      } catch {
        // A sink is best effort: the journal line is written either way
      }
    }
  } finally {
    inSinks = false;
  }
}

/**
 * Create a category-specific logger. Everything it hands to Winston is masked already (#269): the message, the error,
 * its stack and every field — so any format and transport writes it masked. A line of a level that is off is dropped
 * before it is masked (review of PR #331): `debug` in production costs nothing, whatever a request put in it.
 *
 * @example
 * const logger = createLogger(LogCategory.AUTH);
 * logger.info('User authenticated', { userId: '123' });
 * logger.error('Authentication failed', error, { attemptedUser: 'test' });
 */
export function createLogger(category: string): ILogger {
  return {
    debug(message: string, context?: Record<string, unknown>): void {
      if (!winstonLogger.isLevelEnabled('debug')) return;
      winstonLogger.debug(redactText(message), {
        category,
        ...requestFields(),
        ...redactContext(context),
      });
    },

    info(message: string, context?: Record<string, unknown>): void {
      if (!winstonLogger.isLevelEnabled('info')) return;
      winstonLogger.info(redactText(message), {
        category,
        ...requestFields(),
        ...redactContext(context),
      });
    },

    warn(message: string, context?: Record<string, unknown>): void {
      if (!winstonLogger.isLevelEnabled('warn')) return;
      winstonLogger.warn(redactText(message), {
        category,
        ...requestFields(),
        ...redactContext(context),
      });
    },

    error(message: string, error?: Error | null, context?: Record<string, unknown>): void {
      if (!winstonLogger.isLevelEnabled('error')) return;
      // An AppError keeps its cause in `context` (the OpenAI message behind «External service error: OpenAI Chat»)
      const errorContext = (error as { context?: unknown } | null | undefined)?.context;
      const masked = redactText(message);
      const errorMessage = redactedOrNothing(error?.message);
      const request = requestFields();
      winstonLogger.error(masked, {
        category,
        ...request,
        error: errorMessage,
        stack: redactedOrNothing(error?.stack),
        ...(errorContext && typeof errorContext === 'object'
          ? { errorContext: redactContext(errorContext as Record<string, unknown>) }
          : {}),
        ...redactContext(context),
      });
      const requestId = request.requestId ?? (typeof context?.requestId === 'string' ? context.requestId : undefined);
      toSinks({ category: String(category), message: masked, error, errorMessage, requestId });
    },
  };
}

/** Sends the journal lines still batched for Better Stack (#705): on shutdown and before exiting on a crash. */
export function flushLogs(): Promise<void> {
  return shipping ? shipping.flush() : Promise.resolve();
}

/**
 * Export winston logger for advanced use cases
 */
export { winstonLogger };
