/** Cloudflare Worker entry point for the vinext-starter template. */
import { handleImageOptimization, DEFAULT_DEVICE_SIZES, DEFAULT_IMAGE_SIZES } from "vinext/server/image-optimization";
import { withArchive, type ArchiveBucket } from "../db/checkpoint-archive";
import handler from "vinext/server/app-router-entry";
import { handleMcpRequest } from "./mcp";
import { apiErrorResponse, assertLocalAccess } from "../lib/http";

interface Env {
  ASSETS: Fetcher;
  BUCKET?: ArchiveBucket;
  DB: D1Database;
  IMAGES: {
    input(stream: ReadableStream): {
      transform(options: Record<string, unknown>): {
        output(options: { format: string; quality: number }): Promise<{ response(): Response }>;
      };
    };
  };
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

// Image security config. SVG sources with .svg extension auto-skip the
// optimization endpoint on the client side (served directly, no proxy).
// To route SVGs through the optimizer (with security headers), set
// dangerouslyAllowSVG: true in next.config.js and uncomment below:
// const imageConfig: ImageConfig = { dangerouslyAllowSVG: true };

const worker = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return withArchive(env.BUCKET, job=>ctx.waitUntil(job), ()=>serve(request,env,ctx));
  },
};

async function serve(request:Request,env:Env,ctx:ExecutionContext) {
    const url = new URL(request.url);

    try {
      assertLocalAccess(request);
    } catch (error) {
      return withPrivateSecurityHeaders(apiErrorResponse(error));
    }

    if (
      url.pathname === "/mcp" ||
      url.pathname === "/mcp/" ||
      url.pathname === "/api/mcp" ||
      url.pathname === "/api/mcp/"
    ) {
      return handleMcpRequest(request, env);
    }

    if (url.pathname === "/_vinext/image") {
      const allowedWidths = [...DEFAULT_DEVICE_SIZES, ...DEFAULT_IMAGE_SIZES];
      return handleImageOptimization(request, {
        fetchAsset: (path) => env.ASSETS.fetch(new Request(new URL(path, request.url))),
        transformImage: async (body, { width, format, quality }) => {
          const result = await env.IMAGES.input(body).transform(width > 0 ? { width } : {}).output({ format, quality });
          return result.response();
        },
      }, allowedWidths);
    }

    const response = await handler.fetch(request, env, ctx);
    if (isPublicStaticPath(url.pathname)) return response;
    return withPrivateSecurityHeaders(response);
}

export default worker;

function isPublicStaticPath(pathname: string): boolean {
  return pathname === "/favicon.svg" || pathname.startsWith("/_next/static/");
}

function privateSecurityHeaders(): Record<string, string> {
  return { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY" };
}

function withPrivateSecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(privateSecurityHeaders())) headers.set(name, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
