import { DatabaseSync } from "node:sqlite";
import { readdir, readFile } from "node:fs/promises";

// Real SQLite transactions and SQL, without a second decoded JSON mirror.
export async function sqliteD1() {
  const sql = new DatabaseSync(":memory:");
  const migrations = new URL("../../drizzle/", import.meta.url);
  for (const name of (await readdir(migrations)).filter(name => name.endsWith(".sql")).sort()) sql.exec(await readFile(new URL(name, migrations), "utf8"));
  const db = {
    sql, reads: 0,
    prepare(query) {
      let values = [];
      return {
        query, get values() { return values; },
        bind(...args) { values = args; return this; },
        async first() { return sql.prepare(query).get(...values) ?? null; },
        async all() { return { results: sql.prepare(query).all(...values), success: true }; },
        async run() { return { success: true, meta: { changes: Number(sql.prepare(query).run(...values).changes) } }; },
      };
    },
    async batch(statements) {
      sql.exec("BEGIN");
      try {
        const results = [];
        for (const statement of statements) {
          if (/^SELECT/i.test(statement.query)) {
            if (/FROM worldbook_parts/i.test(statement.query)) db.reads++;
            results.push({ ...await statement.all(), meta: { changes: 0 } });
          } else results.push(await statement.run());
        }
        sql.exec("COMMIT");
        return results;
      } catch (error) { sql.exec("ROLLBACK"); throw error; }
    },
  };
  return db;
}
