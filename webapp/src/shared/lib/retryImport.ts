/**
 * A piece of the build loaded with `import()` that tries again after a failure (#378). A browser keeps a failed
 * `import()` until the app is loaded again — Chrome answers the same URL with the same error and does not even ask the
 * network — so the next attempt asks for the piece under a new URL: the one the error names, with `?retry=N`. Where the
 * error names no URL (Safari says only «Importing a module script failed»), the next attempt is the same `load`.
 *
 * A load that succeeded is kept; a failed one is forgotten, so the next call tries again.
 */

const CHUNK_URL = /(https?:\/\/[^\s'"]+?\.js)\b/;

/** The URL of the piece a failed `import()` names: Chrome and Firefox put it in the message. */
export function failedChunkUrl(error: unknown): string | null {
  const message = error instanceof Error ? error.message : String(error);
  return message.match(CHUNK_URL)?.[1] ?? null;
}

const importUrl = (url: string): Promise<unknown> => import(/* @vite-ignore */ url);

export function retryingImport<T>(load: () => Promise<T>, fromUrl: (url: string) => Promise<unknown> = importUrl): () => Promise<T> {
  let ready: Promise<T> | null = null;
  let failedUrl: string | null = null;
  let retries = 0;

  const attempt = (): Promise<T> => {
    if (!failedUrl) return load();
    retries += 1;
    return fromUrl(`${failedUrl}?retry=${retries}`) as Promise<T>;
  };

  return () => {
    ready ??= attempt().catch((error: unknown) => {
      ready = null;
      failedUrl ??= failedChunkUrl(error);
      throw error;
    });
    return ready;
  };
}
