import assert from "node:assert/strict";
import test from "node:test";
import { handle } from "../lib/app.js";
import { moment, planned, stage } from "../lib/videos.js";
import { ENV, world } from "./fake.js";

const B = "https://studio.example";
function client(w, env = ENV) {
  const jar = {};
  const call = async (method, path, body, extra = {}) => {
    const raw = body instanceof Uint8Array;
    const r = await handle(new Request(`${B}/api/${path}`, { method, headers: { ...(method === "POST" ? { "x-studio": "1" } : {}), cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; "), ...extra },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body) }), { env, fetchFn: w.fetch });
    for (const c of r.headers.getSetCookie()) { const [k, v] = c.split(";")[0].split("="); assert.match(c, /HttpOnly; SameSite=Lax.*Secure/); if (v) jar[k] = v; else delete jar[k]; }
    return { status: r.status, to: r.headers.get("location"), d: r.status === 302 ? null : await r.json() };
  };
  return { jar, call, login: () => call("POST", "login", { password: env.APP_PASSWORD }) };
}
const soon = () => new Date(Date.now() + 3 * 86400000).toISOString();

test("nothing works without signing in, or with a wrong or forged session", async () => {
  const w = world(), c = client(w);
  for (const p of ["info", "videos", "channels"]) assert.equal((await c.call("GET", p)).status, 401);
  for (const p of ["videos", "upload/start", "videos/retry", "channels/test"]) assert.equal((await c.call("POST", p, {})).status, 401);
  assert.equal((await c.call("GET", "google/start")).to, "/");
  assert.equal((await c.call("POST", "login", { password: "wrong" })).status, 401);
  await c.login(); assert.equal((await c.call("GET", "info")).status, 200);
  const good = c.jar.studio;
  c.jar.studio = good.slice(0, -2) + "xx"; assert.equal((await c.call("GET", "info")).status, 401);
  c.jar.studio = good; assert.equal((await client(w, { ...ENV, APP_PASSWORD: "another long password" }).call("GET", "info", undefined, { cookie: `studio=${good}` })).status, 401);
  assert.equal((await c.call("POST", "videos", {}, { "x-studio": "0" })).status, 403);
  await c.call("POST", "logout", {}); assert.equal((await c.call("GET", "info")).status, 401);
});
test("setup problems are named without values", async () => {
  const c = client(world(), { APP_PASSWORD: "short", GITHUB_REPO: "a/b" }), me = await c.call("GET", "me");
  assert.deepEqual(me.d.setup.map((x) => x.name), ["APP_PASSWORD", "GITHUB_TOKEN"]); assert.ok(!JSON.stringify(me.d).includes("short\""));
  assert.equal((await c.call("POST", "login", { password: "short" })).status, 503);
});
test("no answer ever contains a secret", async () => {
  const c = client(world().sample()); await c.login();
  for (const p of ["me", "info", "videos", "channels"]) { const t = JSON.stringify((await c.call("GET", p)).d); for (const s of ["t0k", "web-secret", ENV.APP_PASSWORD]) assert.ok(!t.includes(s), p); }
});
test("speaker video: pieces, resend, commit", async () => {
  const w = world(), c = client(w); await c.login();
  const { upload } = (await c.call("POST", "upload/start", {})).d;
  assert.equal(w.releases[upload].draft, true);
  for (const [n, s] of [["cutout.000", "PNG"], ["audio.000", "AAA"], ["audio.001", "lost"], ["audio.001", "BBB"]]) assert.equal((await c.call("POST", `upload?id=${upload}&name=${n}`, Buffer.from(s))).status, 200);
  assert.deepEqual(w.assets[upload].map((a) => [a.name, a.bytes.toString()]), [["cutout.000", "PNG"], ["audio.000", "AAA"], ["audio.001", "BBB"]]);
  for (const n of ["../x", "audio.1", "evil.sh"]) assert.equal((await c.call("POST", `upload?id=${upload}&name=${n}`, Buffer.from("x"))).status, 400);
  const v = { mode: "speaker", lang: "es", name: "Cómo soltar: el pasado", channel: "renace", side: "right", accent: "#00ff00", speaker: " Ana  Torres ", watermark: "RENACE", publish_at: "", upload: { id: upload, audio: 3, cutout: 1 } };
  assert.match((await c.call("POST", "videos", v)).d.error, /Part of the audio/);
  w.clash = 2; v.upload.audio = 2;
  assert.deepEqual((await c.call("POST", "videos", v)).d, { ok: true, project: "es/como-soltar-el-pasado", channel: "RENACE CON FUERZA" });
  assert.equal(w.commits.length, 1); assert.equal(w.commits[0].message, "auto: es/como-soltar-el-pasado");
  const f = w.commits[0].files, d = "projects/es/como-soltar-el-pasado/";
  assert.deepEqual(JSON.parse(f[d + "upload.json"]), { release: upload, audio: 2, cutout: 1 });
  assert.deepEqual(JSON.parse(f[d + "video.json"]), { channel: "renace", format: "speaker", speaker: "Ana Torres", watermark: "RENACE", side: "right", accent: "#00ff00" });
  assert.equal((await c.call("POST", "videos", v)).status, 409);
});
test("script and link videos, and what is refused", async () => {
  const w = world(), c = client(w); await c.login();
  const at = soon(), s = { mode: "script", lang: "en", name: "Mongolia", channel: "default", publish_at: at, text: "one two three four five six seven eight" };
  assert.equal((await c.call("POST", "videos", s)).status, 200); assert.equal(w.commits[0].message, `auto: en/mongolia ${planned(at, "Asia/Karachi")}`);
  assert.equal((await c.call("POST", "videos", { ...s, mode: "link", name: "li", publish_at: "", text: "https://youtu.be/abc", documentary: true })).status, 200);
  assert.equal(w.files["projects/en/li/source.txt"], "https://youtu.be/abc\ndocumentary\n");
  for (const bad of [{ name: "?" }, { lang: "xx" }, { mode: "x" }, { text: "short" }, { channel: "nope", name: "q1" }, { publish_at: "2020-01-01T00:00:00Z", name: "q2" }, { mode: "link", text: "https://evil.example/a", name: "q3" }, { mode: "link", text: "https://youtu.be/a\nrm", name: "q4" }]) assert.equal((await c.call("POST", "videos", { ...s, ...bad })).status, 400, JSON.stringify(bad));
  assert.equal(w.commits.length, 2);
});
test("times survive the trip through the workflow's timezone", () => {
  assert.equal(planned("2030-01-02T13:00:00Z", "Asia/Karachi"), "2030-01-02 18:00");
  for (const z of ["Asia/Karachi", "Europe/Madrid", "America/Mexico_City"]) for (const t of ["2030-07-15T22:30:00.000Z", "2030-01-01T00:05:00.000Z"]) assert.equal(moment(planned(t, z), z), t);
});
test("list shows stage, review, failure and channel", async () => {
  const c = client(world().sample()); await c.login();
  const v = (await c.call("GET", "videos")).d.videos; assert.equal(v.length, 5);
  assert.equal(v[0].stage, 2); assert.equal(v[0].publish_at, "2027-01-03T13:00:00.000Z"); assert.match(v[1].youtube.studio, /studio/); assert.equal(v[2].review.length, 1);
  assert.deepEqual(v[4].failure, { step: "Step 2: auto-match clips", message: "Preparing the video failed\nGemini quota is used up for today." }); assert.equal(v[4].channel, "renace");
  assert.deepEqual([stage("check"), stage("prepare", "Step 0: transcribe the recording"), stage("prepare", "Step 2: auto-match clips"), stage("render", "Step 3: render"), stage("render", "Upload to YouTube")], [0, 1, 2, 3, 4]);
});
test("retry keeps the files, cancel stops the run", async () => {
  const w = world().sample(), c = client(w); await c.login();
  assert.equal((await c.call("POST", "videos/retry", { project: "es/vence-el-miedo", publish_at: "" })).status, 200); assert.deepEqual(w.commits[0], { message: "auto: es/vence-el-miedo", files: {} });
  assert.equal((await c.call("POST", "videos/retry", { project: "es/nothing" })).status, 400); assert.equal((await c.call("POST", "videos/retry", { project: "../x" })).status, 400);
  await c.call("POST", "videos/cancel", { run: 59 }); assert.deepEqual(w.cancelled, [59]);
});
test("connecting channels: known, new, by name, and refusals", async () => {
  const w = world(), c = client(w); await c.login();
  const go = async (code, change = (s) => s) => { const u = new URL((await c.call("GET", "google/start")).to); assert.equal(u.searchParams.get("redirect_uri"), `${B}/api/google/callback`); return decodeURIComponent((await c.call("GET", `google/callback?code=${code}&state=${change(u.searchParams.get("state"))}`)).to); };
  assert.equal(await go("ok"), "/#/channels?connected=RENACE CON FUERZA"); assert.equal(w.commits.length, 0);
  assert.deepEqual(JSON.parse(w.values.YT_REFRESH_TOKEN_RENACE), { client_id: "web-id", client_secret: "web-secret", refresh_token: "refresh-1" });
  w.login = { title: "Motivación Diaria", id: "UC_M" }; await go("ok");
  assert.ok(w.values.YT_REFRESH_TOKEN_MOTIVACION_DIARIA); assert.equal(JSON.parse(w.files["tools/channels.json"])[2].key, "motivacion-diaria");
  w.login = { title: "Extreme Earth Life", id: "UC_E" }; await go("ok"); assert.ok(w.values.YT_REFRESH_TOKEN); assert.equal(JSON.parse(w.files["tools/channels.json"])[0].channel_id, "UC_E");
  const n = Object.keys(w.values).length; w.login = { title: "Other", id: "UC_O" };
  assert.match(await go("ok", () => "forged"), /expired/); assert.match(await go("old"), /already used/); assert.match(await go("untick"), /upload permission/); w.login = null; assert.match(await go("ok"), /no YouTube channel/);
  assert.equal(Object.keys(w.values).length, n);
});
test("channel test and token problems in plain words", async () => {
  const w = world(), c = client(w); await c.login();
  await c.call("POST", "channels/test", { key: "renace" }); assert.deepEqual(w.dispatched, ["renace"]); assert.equal((await c.call("GET", "channels")).d.channels[1].check.status, "in_progress");
  assert.equal((await c.call("POST", "channels/test", { key: "nope" })).status, 400);
  const x = client(w, { ...ENV, GITHUB_TOKEN: "expired" }); await x.login(); assert.match((await x.call("GET", "info")).d.error, /refused the access token/);
});
test("Vercel's rewritten address finds the same route", async () => {
  const r = await handle(new Request(`${B}/api?r=me`), { env: ENV, fetchFn: world().fetch }); assert.equal((await r.json()).ok, true);
});
