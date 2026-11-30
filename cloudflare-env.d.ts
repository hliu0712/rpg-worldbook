type Fetcher = {
  fetch(input: Request | string, init?: RequestInit): Promise<Response>;
};

type D1Result = {
  success: boolean;
  meta: { changes?: number; [key: string]: unknown };
};

type D1PreparedStatement = {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[]; success: boolean }>;
  run(): Promise<D1Result>;
};

type D1Database = {
  prepare(query: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<D1Result[]>;
};

declare module "cloudflare:workers" {
  export const env: {
    DB?: D1Database;
    BUCKET?: import("./db/checkpoint-archive").ArchiveBucket;
  };
}
