// Teammates. tools/team.json is public: names only, never a password.
// A teammate's password is worked out from the site's own secrets, so the owner
// can always look it up and nothing has to be stored.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import * as ch from "./channels.js";
import { UserError } from "./config.js";

export const FILE = "tools/team.json";
const KEY = /^[a-z0-9][a-z0-9-]{0,29}$/, LETTERS = "abcdefghjkmnpqrstuvwxyz23456789";
export const newVersion = () => randomBytes(9).toString("hex");

export function parse(text) {
  let items;
  try { items = JSON.parse(text || "[]"); } catch { throw new UserError(`${FILE} in the repo isn't valid JSON.`, 502); }
  return (Array.isArray(items) ? items : []).filter((m) => m && KEY.test(m.key || "") && m.version);
}
export const text = (items) => JSON.stringify(items, null, 2) + "\n";

export function password(c, member) {
  const secret = createHash("sha256").update(`team|${c.password}|${c.token}`).digest();
  const d = createHmac("sha256", secret).update(`${member.key}|${member.version}`).digest();
  const s = Array.from({ length: 12 }, (_, i) => LETTERS[d.readUInt16BE(i * 2) % LETTERS.length]).join("");
  return `${member.key}-${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}
export const looksLike = (given) => /^[a-z0-9-]+(-[a-z0-9]{4}){3}$/.test(given);
export function find(c, items, given) {
  const hash = (s) => createHash("sha256").update(s).digest();
  return items.find((m) => timingSafeEqual(hash(password(c, m)), hash(given))) || null;
}
export function add(items, name) {
  const clean = String(name || "").split(/\s+/).filter(Boolean).join(" ").slice(0, 40), key = ch.plain(clean).slice(0, 30).replace(/-+$/, "");
  if (!KEY.test(key)) throw new UserError("Write the teammate's name in English letters or numbers.");
  if (items.some((m) => m.key === key)) throw new UserError(`${clean} is already in your team.`, 409);
  return [...items, { key, name: clean, version: newVersion() }];
}

// What somebody may use. The owner: every approved channel. A teammate: only
// channels they connected themselves, once the owner has approved them.
export const sees = (who, x) => who.owner || x.owner === who.key;
export const uses = (who, x) => sees(who, x) && !x.pending;
