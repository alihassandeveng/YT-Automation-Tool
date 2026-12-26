// The dashboard on this computer: node test/dev.js [--fake]
// --fake: pretend GitHub and Google (password: correct horse battery).
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { handle } from "../lib/app.js";

const root = fileURLToPath(new URL("../public", import.meta.url)), port = +(process.env.PORT || 3210);
const headers = Object.fromEntries(JSON.parse(await readFile(new URL("../vercel.json", import.meta.url))).headers[0].headers.map((h) => [h.key, h.value]));
const types = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };
let options = {};
if (process.argv.includes("--fake")) { const { world, ENV } = await import("./fake.js"); options = { env: process.env.NOSETUP ? {} : ENV, fetchFn: world().sample().team().fetch }; }

createServer(async (q, a) => {
  const url = new URL(q.url, `http://${q.headers.host}`);
  if (url.pathname.startsWith("/api/")) {
    const parts = []; for await (const p of q) parts.push(p);
    const r = await handle(new Request(url, { method: q.method, headers: q.headers, body: ["GET", "HEAD"].includes(q.method) ? undefined : Buffer.concat(parts) }), options);
    a.writeHead(r.status, { ...Object.fromEntries(r.headers), ...(r.headers.getSetCookie().length ? { "set-cookie": r.headers.getSetCookie() } : {}) });
    return a.end(Buffer.from(await r.arrayBuffer()));
  }
  const file = normalize(join(root, url.pathname === "/" ? "index.html" : url.pathname));
  try { if (!file.startsWith(root)) throw 0; const d = await readFile(file); a.writeHead(200, { ...headers, "Content-Type": types[extname(file)] || "application/octet-stream" }); a.end(d); }
  catch { a.writeHead(404); a.end("Not found"); }
}).listen(port, "127.0.0.1", () => console.log(`http://localhost:${port}`));
