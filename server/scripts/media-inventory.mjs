// Read-only operator report. Use a dedicated store and its matching database.
// Never expose the result through HTTP or paste private keys into public logs.
import "dotenv/config";
import { list } from "@vercel/blob";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import pg from "pg";

async function* inventory() {
  if (process.env.MEDIA_DRIVER === "blob") {
    let cursor;
    do {
      const page = await list({ cursor });
      for (const object of page.blobs) yield [object.pathname, object.uploadedAt];
      cursor = page.cursor;
    } while (cursor);
    return;
  }
  if (process.env.NODE_ENV === "production" || process.env.VERCEL)
    throw Error("Expected private Blob");
  const dir = process.env.MEDIA_DIR || join(homedir(), ".leaf-media");
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isFile()) yield [entry.name, (await stat(join(dir, entry.name))).mtime];
  }
}

if (!process.env.DATABASE_URL) throw Error("Missing DATABASE_URL");
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  const { rows } = await client.query('SELECT "key" FROM "Media"');
  const keys = new Set(rows.map((row) => row.key));
  const cutoff = Date.now() - 7 * 86400000;
  for await (const [key, date] of inventory()) {
    if (!keys.delete(key) && date.getTime() < cutoff && /^[0-9a-f-]{36}\.webp$/.test(key))
      console.log("Review unreferenced object", key);
  }
  console.log("Missing referenced objects", keys.size);
} finally {
  await client.end();
}
