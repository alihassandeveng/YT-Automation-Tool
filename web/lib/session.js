// The owner has APP_PASSWORD; teammates have their own (team.js). The cookie is signed with a key made from the
// password and the GitHub token, so changing either signs everybody out.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

const DAYS = 30;
const hash = (s) => createHash("sha256").update(s).digest();
const key = (c) => hash(`session|${c.password}|${c.token}`);
const sign = (c, text) => createHmac("sha256", key(c)).update(text).digest("base64url");

export function seal(c, data, seconds) {
  const body = Buffer.from(JSON.stringify({ ...data, exp: Date.now() + seconds * 1000 })).toString("base64url");
  return `${body}.${sign(c, body)}`;
}
export function open(c, value, kind) {
  const [body, mac] = String(value || "").split(".");
  if (!body || !mac) return null;
  const a = Buffer.from(mac), b = Buffer.from(sign(c, body));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const data = JSON.parse(Buffer.from(body, "base64url").toString());
  return data.exp > Date.now() && data.kind === kind ? data : null;
}
export function cookies(request) {
  const out = {};
  for (const part of (request.headers.get("cookie") || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}
export function cookie(name, value, seconds, secure) {
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secure ? "; Secure" : ""}`;
}
export const samePassword = (c, given) => timingSafeEqual(hash(String(given || "")), hash(c.password));
export const newSession = (c, member) => ({ seconds: DAYS * 86400,
  value: seal(c, { kind: "session", ...(member ? { member: member.key, version: member.version } : {}) }, DAYS * 86400) });
export const session = (c, request) => open(c, cookies(request).studio, "session");
