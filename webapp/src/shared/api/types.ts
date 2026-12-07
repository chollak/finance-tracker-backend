// API Response wrapper types
export interface ApiResponse<T> {
  data: T;
  error?: string;
  message?: string;
}

export interface ApiError {
  message: string;
  statusCode?: number;
  errors?: Record<string, string[]>;
  /** The reason the server gave, whichever envelope it used (see readServerError). */
  serverMessage?: string;
  code?: string;
  /**
   * The id of the request (#708): the server's `X-Request-Id`, else the one the client sent. Every log line of the
   * request carries it, so «Номер запроса» on an error screen finds them. Missing only on errors made before a send.
   */
  requestId?: string;
}
