/**
 * Base application error with standardized structure
 */
export abstract class AppError extends Error {
  abstract readonly code: string;
  abstract readonly statusCode: number;
  readonly timestamp: string;

  constructor(message: string, public readonly context?: Record<string, unknown>) {
    super(message);
    this.name = this.constructor.name;
    this.timestamp = new Date().toISOString();
    
    // Ensure proper stack trace
    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, this.constructor);
    }
  }

  toJSON() {
    return {
      name: this.name,
      message: this.message,
      code: this.code,
      statusCode: this.statusCode,
      timestamp: this.timestamp,
      context: this.context
    };
  }
}

// Specific error types
export class ValidationError extends AppError {
  readonly code = 'VALIDATION_ERROR';
  readonly statusCode = 400;

  constructor(message: string, public readonly field?: string, context?: Record<string, unknown>) {
    super(message, { ...context, field });
  }
}

/**
 * What a 404 did not find, as the message names it and as `context.resource` gives it to a program (#359): a client
 * tells a record deleted elsewhere from a category that is gone by the key, not by the start of the English message.
 * A new kind of «not found» is added here, so its key is chosen once.
 */
const NOT_FOUND_RESOURCES = {
  Transaction: 'transaction',
  Category: 'category',
  Account: 'account',
  Move: 'move',
  Audit: 'audit',
  'Audit candidate': 'audit_candidate',
  Goal: 'goal',
  User: 'user',
  'Merchant rule': 'merchant_rule',
  'Savings goal': 'savings_goal',
} as const;

export type NotFoundResource = keyof typeof NOT_FOUND_RESOURCES;

/**
 * The message stays «<Resource> not found: <id>»: iOS builds before #359 read its start, and stay on phones until the
 * weekly re-signing. The id is in the message only, not in the context.
 */
export class NotFoundError extends AppError {
  readonly code = 'NOT_FOUND';
  readonly statusCode = 404;

  constructor(resource: NotFoundResource, identifier?: string) {
    super(`${resource} not found${identifier ? `: ${identifier}` : ''}`, { resource: NOT_FOUND_RESOURCES[resource] });
  }
}

export class ExternalServiceError extends AppError {
  readonly code = 'EXTERNAL_SERVICE_ERROR';
  readonly statusCode = 502;

  constructor(service: string, originalError?: Error) {
    super(`External service error: ${service}`, { originalError: originalError?.message });
  }
}

export class ConfigurationError extends AppError {
  readonly code = 'CONFIGURATION_ERROR';
  readonly statusCode = 500;

  constructor(message: string) {
    super(`Configuration error: ${message}`);
  }
}

export class BusinessLogicError extends AppError {
  readonly code = 'BUSINESS_LOGIC_ERROR';
  readonly statusCode = 422;

  constructor(message: string, context?: Record<string, unknown>) {
    super(message, context);
  }
}

/**
 * The storage failed (the database is busy, the disk) or something unexpected happened (#270): nothing was wrong with
 * the request, and the same request may succeed later — the Mini App's queue and the iOS app send it again on a 5xx.
 * `INTERNAL_ERROR`, the code of any unexpected exception; the cause stays in the log, the answer has the message only.
 * A broken business rule is a `BusinessLogicError` (422), never this.
 */
export class StorageError extends AppError {
  readonly code = 'INTERNAL_ERROR';
  readonly statusCode = 500;

  constructor(message: string) {
    super(message);
  }
}

export class AuthorizationError extends AppError {
  readonly code = 'AUTHORIZATION_ERROR';
  readonly statusCode = 403;

  constructor(message: string, context?: Record<string, unknown>) {
    super(message, context);
  }
}

/** The request clashes with existing data — a duplicate name, an account that already has records. */
export class ConflictError extends AppError {
  readonly code = 'CONFLICT';
  readonly statusCode = 409;

  constructor(message: string, context?: Record<string, unknown>) {
    super(message, context);
  }
}

// Error factory
export class ErrorFactory {
  static validation(message: string, field?: string): ValidationError {
    return new ValidationError(message, field);
  }

  static notFound(resource: NotFoundResource, identifier?: string): NotFoundError {
    return new NotFoundError(resource, identifier);
  }

  static externalService(service: string, originalError?: Error): ExternalServiceError {
    return new ExternalServiceError(service, originalError);
  }

  static configuration(message: string): ConfigurationError {
    return new ConfigurationError(message);
  }

  static businessLogic(message: string, context?: Record<string, unknown>): BusinessLogicError {
    return new BusinessLogicError(message, context);
  }

  static authorization(message: string, context?: Record<string, unknown>): AuthorizationError {
    return new AuthorizationError(message, context);
  }
}