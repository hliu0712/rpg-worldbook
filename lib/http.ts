export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly headers?: Record<string, string>,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export function assertLocalAccess(request: Request): void {
  const url = new URL(request.url);
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    throw new ApiError(403, "Worldbook only accepts local loopback requests.");
  }
  const submittedOrigin = request.headers.get("origin");
  const fetchSite = request.headers.get("sec-fetch-site")?.toLowerCase();
  if ((submittedOrigin !== null && submittedOrigin !== url.origin) ||
      (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none")) {
    throw new ApiError(403, "Cross-origin access to Worldbook is forbidden.");
  }
}

export function apiErrorResponse(error: unknown): Response {
  if (error instanceof ApiError) return Response.json({ error: error.message }, { status: error.status, headers: error.headers });
  return Response.json({ error: error instanceof Error ? error.message : "Unexpected error" }, { status: 500 });
}
