// API barrel export
export { apiClient, onMiniAppRefused, onSessionLost, requestIdOf, serverAnswers, REQUEST_TIMEOUT_CODE, type RequestOptions } from './client';
export { requestFailure, type RequestFailure } from './requestFailure';
export { installClientErrorReporting, reportClientError, type ClientErrorKind } from './clientErrors';
export { dropLegacyApiCache, forgetCachedResponses } from './responseCache';
export type { ApiSchema } from './schemaTypes';
export type { ApiResponse, ApiError } from './types';
