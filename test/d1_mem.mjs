import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const schema = readFileSync(join(root, "schema.sql"), "utf8");

export function openMemDB() {
  const db = new DatabaseSync(":memory:");
  db.exec(schema);
  return db;
}

export function d1FromSqlite(db) {
  return {
    prepare(sql) {
      const make = (params) => {
        const stmt = db.prepare(sql);
        return {
          async run() {
            const info = stmt.run(...params);
            return { success: true, meta: { changes: info.changes, last_row_id: info.lastInsertRowid } };
          },
          async first() {
            const row = stmt.get(...params);
            return row ?? null;
          },
          async all() {
            return { results: stmt.all(...params) };
          },
        };
      };
      const unbound = make([]);
      unbound.bind = (...args) => make(args);
      return unbound;
    },
  };
}
