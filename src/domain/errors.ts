export class ApiError extends Error {
  constructor(public readonly status: number, public readonly title: string, message: string, public readonly type = 'about:blank', public readonly errors?: unknown) {
    super(message);
    this.name = 'ApiError';
  }
}

export function problem(status: number, title: string, detail: string, errors?: unknown): ApiError {
  return new ApiError(status, title, detail, `https://stayledger.app/problems/${status}`, errors);
}

export function problemResponse(error: unknown, requestId: string): Response {
  const known = error instanceof ApiError ? error : undefined;
  const status = known?.status ?? 500;
  const body: Record<string, unknown> = {
    type: known?.type ?? 'about:blank',
    title: known?.title ?? 'Internal Server Error',
    status,
    detail: known?.message ?? 'An unexpected error occurred.',
    instance: undefined,
    requestId
  };
  if (known?.errors) body.errors = known.errors;
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/problem+json; charset=utf-8', 'cache-control': 'no-store' } });
}
