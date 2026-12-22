// The browser's helper for the app's JSON routes. An error keeps the HTTP status (0 when the server couldn't be reached at all)
// and the route's error code, so a caller can tell a lost connection, which is worth retrying, from a refusal.
export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
    this.name = "ApiError";
  }
}

// timeoutMs bounds a request that would otherwise hang on a dead mobile connection and hold up every save queued behind it.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function api<T = any>(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
  const { timeoutMs, ...request } = init;
  const timeout = timeoutMs ? AbortSignal.timeout(timeoutMs) : null;
  const signal = timeout && request.signal ? AbortSignal.any([request.signal, timeout]) : timeout ?? request.signal;
  let response: Response;
  try {
    response = await fetch(url, { ...request, signal });
  } catch (cause) {
    if (request.signal?.aborted) throw cause;
    const timedOut = Boolean(timeout?.aborted);
    throw new ApiError(timedOut ? "The server took too long to answer" : "Can't reach the server", 0, timedOut ? "TIMEOUT" : "NETWORK");
  }
  if (response.status === 204 || response.status === 205) return undefined as T;
  // A body that isn't JSON is a proxy's error page or a sign-in page, not the route's answer; a body cut off by the timeout is a lost connection.
  let body: (T & { error?: string; code?: string }) | null = null;
  let parsed = false;
  try { body = await response.json(); parsed = true; } catch { body = null; }
  if (!parsed) {
    if (request.signal?.aborted) throw request.signal.reason ?? new DOMException("Aborted", "AbortError");
    const timedOut = Boolean(timeout?.aborted);
    throw new ApiError(timedOut ? "The server took too long to answer" : `Unexpected answer from the server (${response.status})`, timedOut || response.ok ? 0 : response.status, timedOut ? "TIMEOUT" : "BAD_RESPONSE");
  }
  if (!response.ok) {
    const record = body && typeof body === "object" ? body : null;
    throw new ApiError(record?.error || `Request failed (${response.status})`, response.status, record?.code ?? record?.error);
  }
  return body as T;
}
