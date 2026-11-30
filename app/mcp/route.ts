import { env } from "cloudflare:workers";
import { handleMcpRequest } from "../../worker/mcp";

export const dynamic = "force-dynamic";

function handle(request: Request): Promise<Response> {
  if (!env.DB) return Promise.resolve(Response.json({ error: "D1 database binding is unavailable" }, { status: 503 }));
  return handleMcpRequest(request, { DB: env.DB });
}

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
export const OPTIONS = handle;
