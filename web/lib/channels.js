// The same rules as tools/channels.py; keep the two in step.
import { createHash, randomBytes } from "node:crypto";
import { UserError } from "./config.js";

export const FILE = "tools/channels.json";
const KEY = /^[a-z0-9][a-z0-9-]{0,39}$/;
const SCOPES = ["https://www.googleapis.com/auth/youtube.upload", "https://www.googleapis.com/auth/youtube.readonly"];

export function parse(text) {
  let items = [];
  try { items = JSON.parse(text || "[]"); } catch { throw new UserError(`${FILE} in the repo isn't valid JSON.`, 502); }
  items = items.filter((c) => c && KEY.test(c.key || ""));
  if (!items.some((c) => c.key === "default")) items.unshift({ key: "default", name: "Default channel", channel_id: null });
  return items;
}
export const secretName = (key) => key === "default" ? "YT_REFRESH_TOKEN" : "YT_REFRESH_TOKEN_" + key.toUpperCase().replaceAll("-", "_");
export const plain = (s) => String(s || "").normalize("NFKD").replace(/[^\x00-\x7f]/g, "").toLowerCase()
  .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

// `member`: the teammate connecting it. They get a channel of their own, never
// one that is already in the list.
export function keyFor(items, name, id, member) {
  const listed = items.find((c) => c.channel_id === id);
  if (member && listed && listed.owner !== member) throw new UserError("This channel is already in the studio. Choose a different channel.");
  const known = listed || !member &&
    items.find((c) => !c.channel_id && (c.name || "").trim().toLowerCase() === name.trim().toLowerCase());
  if (known) return known.key;
  const base = plain(name).slice(0, 36).replace(/-+$/, "") || "channel";
  let key = base;
  for (let n = 2; items.some((c) => c.key === key); n++) key = `${base}-${n}`;
  return key;
}
export function upsert(items, key, name, id, member) {
  const found = items.find((c) => c.key === key);
  if (found && ((found.channel_id && found.channel_id !== id) || (member && found.owner !== member))) throw new UserError("The channel list just changed. Connect the channel again.");
  if (found) Object.assign(found, { name, channel_id: id });
  else items.push({ key, name, channel_id: id, ...(member ? { owner: member, pending: true } : {}) });
  return JSON.stringify(items, null, 2) + "\n";
}

// ------------------------------------------------------------ Google sign-in
export function googleStart(c, redirect) {
  const verifier = randomBytes(48).toString("base64url"), state = randomBytes(16).toString("base64url");
  const url = "https://accounts.google.com/o/oauth2/v2/auth?" + new URLSearchParams({
    client_id: c.googleId, redirect_uri: redirect, response_type: "code", scope: SCOPES.join(" "),
    access_type: "offline", prompt: "select_account consent", state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" });
  return { url, verifier, state };
}

export async function googleFinish(c, code, verifier, redirect, fetchFn = fetch) {
  const r = await fetchFn("https://oauth2.googleapis.com/token", { method: "POST", body: new URLSearchParams({
    code, client_id: c.googleId, client_secret: c.googleSecret, redirect_uri: redirect,
    grant_type: "authorization_code", code_verifier: verifier }) });
  const tok = await r.json().catch(() => ({}));
  if (!r.ok) {
    throw new UserError(tok.error === "invalid_grant" ? "That sign-in was already used or is too old. Connect the channel again."
      : tok.error === "invalid_client" ? "Google doesn't accept GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET. Check both in Vercel."
      : `Google refused the sign-in: ${tok.error_description || tok.error || r.status}`);
  }
  if (!tok.refresh_token) throw new UserError("Google didn't give a lasting login. Remove the app at myaccount.google.com/permissions, then connect again.");
  if (!(tok.scope || "").includes(SCOPES[0])) throw new UserError("The upload permission wasn't ticked. Connect again and tick both boxes.");
  const y = await fetchFn("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", { headers: { Authorization: `Bearer ${tok.access_token}` } });
  const list = await y.json().catch(() => ({}));
  if (!y.ok) throw new UserError(`Signed in, but YouTube didn't answer: ${list.error?.message || y.status}`);
  const ch = list.items?.[0];
  if (!ch) throw new UserError("This Google account has no YouTube channel. Connect again and choose another account.");
  return { refresh: tok.refresh_token, name: ch.snippet.title, id: ch.id };
}
