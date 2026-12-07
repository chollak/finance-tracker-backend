/**
 * Logging module exports
 *
 * @example
 * import { createLogger, LogCategory } from './shared/infrastructure/logging';
 *
 * const logger = createLogger(LogCategory.AUTH);
 * logger.info('User logged in', { userId: '123' });
 * logger.error('Login failed', error, { email: 'test@example.com' });
 */

export { createLogger, logger, LogCategory, winstonLogger, setErrorSink, flushLogs } from './logger';
export type { ILogger, LogCategoryType, ErrorLogEntry, ErrorSink } from './logger';
export { currentRequestContext, requestIdFrom, runWithRequestContext } from './requestContext';
export type { RequestContext } from './requestContext';
export { createRefusalLog, REFUSAL_LOG_MAX_IDS, REFUSAL_LOG_WINDOW_MS } from './refusalLog';
export type { RefusalLog, RefusalLogOptions } from './refusalLog';
