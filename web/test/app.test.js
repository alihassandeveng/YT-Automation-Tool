import assert from "node:assert/strict";
import test from "node:test";
import { statSync } from "node:fs";
import { handle } from "../lib/app.js";
import { github } from "../lib/github.js";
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
  assert.deepEqual(JSON.parse(f[d + "video.json"]), { channel: "renace", title: "Cómo soltar: el pasado", format: "speaker", speaker: "Ana Torres", watermark: "RENACE", side: "right", accent: "#00ff00" });
  assert.equal((await c.call("POST", "videos", v)).status, 409);
});
test("script and link videos, and what is refused", async () => {
  const w = world(), c = client(w); await c.login();
  const at = soon(), s = { mode: "script", lang: "en", name: "Mongolia", channel: "default", publish_at: at, text: "one two three four five six seven eight" };
  assert.equal((await c.call("POST", "videos", s)).status, 200); assert.equal(w.commits[0].message, `auto: en/mongolia ${planned(at, "Asia/Karachi")}`);
  assert.equal((await c.call("POST", "videos", { ...s, mode: "link", name: "li", publish_at: "", text: "https://youtu.be/abc", documentary: true })).status, 200);
  assert.equal(w.files["projects/en/li/source.txt"], "https://youtu.be/abc\ndocumentary\n");
  for (const bad of [{ name: "?" }, { lang: "xx" }, { mode: "x" }, { text: "short" }, { publish_at: "2020-01-01T00:00:00Z", name: "q2" }, { mode: "link", text: "https://evil.example/a", name: "q3" }, { mode: "link", text: "https://youtu.be/a\nrm", name: "q4" }]) assert.equal((await c.call("POST", "videos", { ...s, ...bad })).status, 400, JSON.stringify(bad));
  assert.equal((await c.call("POST", "videos", { ...s, channel: "nope", name: "q1" })).status, 403);
  assert.equal((await c.call("POST", "upload/start", { project: "en/mongolia" })).status, 409);
  assert.equal(w.commits.length, 2);
});
test("the chosen voice is saved, and only one of that language", async () => {
  const w = world(), c = client(w); await c.login();
  const { voices, langs } = (await c.call("GET", "info")).d, s = { mode: "script", channel: "default", publish_at: "", text: "one two three four five six seven eight" };
  const set = (p) => JSON.parse(w.files[`projects/${p}/video.json`]);
  assert.deepEqual(Object.keys(voices), Object.keys(langs));
  for (const [lang, list] of Object.entries(voices)) for (const sex of ["male", "female"]) {
    const v = list.find((x) => x.sex === sex); assert.ok(v, `${lang} ${sex}`);
    assert.equal((await c.call("POST", "videos", { ...s, lang, name: `v ${sex}`, voice: v.id })).status, 200);
    assert.deepEqual(set(`${lang}/v-${sex}`), { channel: "default", title: `v ${sex}`, voice: v.id });
  }
  for (const v of Object.values(voices).flat()) assert.ok(statSync(new URL(`../public/voices/${v.id}.mp3`, import.meta.url)).size > 20000, v.id);
  assert.equal((await c.call("POST", "videos", { ...s, mode: "link", text: "https://youtu.be/abc", lang: "ur", name: "li", voice: "ur-PK-UzmaNeural" })).status, 200); assert.equal(set("ur/li").voice, "ur-PK-UzmaNeural");
  for (const voice of ["ur-PK-UzmaNeural", "x; rm -rf", { a: 1 }]) assert.equal((await c.call("POST", "videos", { ...s, lang: "en", name: "bad", voice })).status, 400);
  assert.equal((await c.call("POST", "videos", { ...s, lang: "en", name: "none" })).status, 200); assert.deepEqual(set("en/none"), { channel: "default", title: "none" });
});
test("the typed name is the YouTube title, word for word", async () => {
  const w = world(), c = client(w); await c.login();
  const s = { mode: "script", channel: "default", publish_at: "", text: "one two three four five six seven eight", lang: "es" };
  assert.equal((await c.call("POST", "videos", { ...s, name: '  ¿Qué  PASA? "6 Tricks" \u{1F525} ' })).status, 200);
  assert.equal(JSON.parse(w.files["projects/es/que-pasa-6-tricks/video.json"]).title, '¿Qué PASA? "6 Tricks" \u{1F525}');
  assert.equal((await c.call("GET", "videos")).d.videos.find((v) => v.project === "es/que-pasa-6-tricks").title, '¿Qué PASA? "6 Tricks" \u{1F525}');
  assert.equal((await c.call("POST", "videos", { ...s, name: "a <b> c" })).status, 400);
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
test("a failed video says when it starts again by itself", async () => {
  const w = world().sample(), c = client(w); await c.login();
  const run = w.runs.find((r) => r.id === 55); Object.assign(run, { head_sha: "abc55", run_attempt: 2, updated_at: new Date().toISOString() });
  const get = async () => (await c.call("GET", "videos")).d.videos[4], say = (d) => { w.statuses.abc55 = [{ context: "studio-retry", description: JSON.stringify(d) }]; };
  assert.deepEqual((await get()).retry, { checking: true });
  say({ run: 55, a: 1, of: 5, try: 2, due: 1798500000, why: "error" }); assert.deepEqual((await get()).retry, { checking: true }); // about the try before
  say({ run: 55, a: 2, of: 5, try: 3, due: 1798500000, why: "quota" }); assert.deepEqual((await get()).retry, { at: new Date(1798500000000).toISOString(), number: 3, of: 5, quota: true });
  say({ run: 55, a: 2, of: 5, stop: "you" }); assert.deepEqual((await get()).retry, { stop: "you" });
  delete w.statuses.abc55; run.updated_at = "2026-01-01T00:00:00Z"; assert.equal((await get()).retry, null);
});
test("live progress: numbers, stage changes, only for the right person", async () => {
  const { w, boss, mate } = await studio(), v = (await boss.call("GET", "videos")).d.videos[0], look = async (c, tickets) => (await c.call("POST", "videos/live", { tickets })).d.runs;
  assert.deepEqual(v.progress, { part: "clips", done: 12, of: 40 }); assert.equal(v.sha, undefined);
  w.statuses.abc59[0].description = '{"part":"clips","done":30,"of":40}';
  assert.deepEqual(await look(boss, [v.live]), [{ run: 59, stage: 2, progress: { part: "clips", done: 30, of: 40 }, over: false }]);
  assert.deepEqual(await look(mate, [v.live]), []); assert.deepEqual(await look(boss, [v.live + "x", "junk", null]), []);
  w.jobs[59] = [{ name: "prepare", status: "completed" }, { name: "render", status: "in_progress", steps: [{ name: "Step 3: render", status: "in_progress" }] }];
  assert.deepEqual((await look(boss, [v.live]))[0], { run: 59, stage: 3, progress: null, over: false }); // the old numbers no longer fit
  delete w.statuses; assert.equal((await look(boss, [v.live]))[0].stage, 3); // no numbers: the stage still shows
  w.jobs[59][1].status = "completed"; assert.equal((await look(boss, [v.live]))[0].over, true);
  assert.equal((await client(w).call("POST", "videos/live", { tickets: [v.live] })).status, 401);
});
test("unchanged answers from GitHub are asked for with their tag", async () => {
  let n = 0, free = 0; const f = async (_u, o) => { if (o.headers["If-None-Match"] === '"a"') { free++; return new Response(null, { status: 304 }); } n++; return new Response('{"x":1}', { headers: { etag: '"a"' } }); };
  const gh = github({ token: "t", repo: "etag/test" }, f); for (let i = 0; i < 3; i++) assert.deepEqual(await gh.call("GET", "/y", null, { live: true }), { x: 1 });
  assert.deepEqual([n, free], [1, 2]);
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

// ---------------------------------------------------------------- teammates
async function studio() {
  const w = world().sample(), boss = client(w); await boss.login();
  assert.equal((await boss.call("POST", "team/add", { name: " USAMA  YT " })).status, 200);
  const password = (await boss.call("GET", "team")).d.members[0].password, mate = client(w);
  assert.equal((await mate.call("POST", "login", { password })).status, 200);
  const connect = async (c) => { const u = new URL((await c.call("GET", "google/start")).to); return decodeURIComponent((await c.call("GET", `google/callback?code=ok&state=${u.searchParams.get("state")}`)).to); };
  return { w, boss, mate, password, connect };
}
const script = { mode: "script", lang: "en", text: "one two three four five six seven eight", publish_at: "" };

test("a teammate sees and touches nothing of the owner's", async () => {
  const { w, mate, password, boss } = await studio(), n = w.commits.length;
  assert.match(password, /^usama-yt(-[a-z2-9]{4}){3}$/); assert.ok(!w.files["tools/team.json"].includes(password.slice(9)));
  const info = (await mate.call("GET", "info")).d; assert.deepEqual([info.owner, info.name, info.channels, info.names, info.repo], [false, "USAMA YT", [], [], null]);
  assert.deepEqual((await mate.call("GET", "videos")).d.videos, []); assert.deepEqual((await mate.call("GET", "channels")).d.channels, []);
  for (const channel of ["default", "renace", "", undefined]) assert.equal((await mate.call("POST", "videos", { ...script, name: "steal", channel })).status, 403);
  for (const project of ["es/vence-el-miedo", "en/andes-survivors"]) assert.equal((await mate.call("POST", "videos/retry", { project })).status, 403);
  for (const run of [59, 1, 12345]) assert.equal((await mate.call("POST", "videos/cancel", { run })).status, 403);
  assert.deepEqual(w.cancelled, []); assert.equal((await mate.call("POST", "channels/test", { key: "renace" })).status, 400);
  assert.equal((await mate.call("GET", "team")).status, 403); for (const a of ["add", "reset", "remove", "approve", "decline"]) assert.equal((await mate.call("POST", `team/${a}`, { key: "renace", name: "x" })).status, 403);
  const theirs = (await boss.call("POST", "upload/start", {})).d.upload; assert.equal((await mate.call("POST", `upload?id=${theirs}&name=audio.000`, Buffer.from("x"))).status, 403);
  w.releases[7] = { id: 7, draft: false, tag_name: "video-es-x-1" }; w.assets[7] = []; assert.equal((await mate.call("POST", "upload?id=7&name=audio.000", Buffer.from("x"))).status, 403);
  assert.equal(w.commits.length, n);
});
test("a teammate can't take over a channel that is already listed", async () => {
  const { w, mate, connect } = await studio(), before = w.files["tools/channels.json"];
  assert.match(await connect(mate), /already in the studio/); assert.equal(w.files["tools/channels.json"], before); assert.deepEqual(w.values, {});
  w.login = { title: "EXTREME EARTH LIFE", id: "UC_FAKE" }; await connect(mate); // same name as the owner's, which has no id yet
  const list = JSON.parse(w.files["tools/channels.json"]); assert.equal(list[0].channel_id, null); assert.deepEqual(list[2], { key: "extreme-earth-life", name: "EXTREME EARTH LIFE", channel_id: "UC_FAKE", owner: "usama-yt", pending: true });
  assert.deepEqual(Object.keys(w.values), ["YT_REFRESH_TOKEN_EXTREME_EARTH_LIFE"]);
});
test("their channel works only after approval, and the owner can remove it", async () => {
  const { w, boss, mate, connect } = await studio(); w.login = { title: "Usama Tech", id: "UC_U" };
  assert.match(await connect(mate), /waiting=Usama Tech/); assert.match(await connect(mate), /waiting=/); assert.equal(JSON.parse(w.files["tools/channels.json"]).length, 3);
  const v = { ...script, name: "my first", channel: "usama-tech" };
  assert.match((await mate.call("POST", "videos", v)).d.error, /waiting for approval/); assert.equal((await boss.call("POST", "videos", v)).status, 403);
  assert.equal((await boss.call("GET", "info")).d.waiting, 1); assert.equal((await boss.call("POST", "team/approve", { key: "renace" })).status, 400);
  assert.equal((await boss.call("POST", "team/decline", { key: "renace" })).status, 400); assert.ok(w.secrets.YT_REFRESH_TOKEN_RENACE);
  assert.equal((await boss.call("POST", "team/approve", { key: "usama-tech" })).status, 200);
  const up = (await mate.call("POST", "upload/start", {})).d.upload; assert.equal((await mate.call("POST", `upload?id=${up}&name=audio.000`, Buffer.from("x"))).status, 200);
  assert.equal((await mate.call("POST", "videos", v)).d.channel, "Usama Tech");
  const mine = (await mate.call("GET", "videos")).d.videos; assert.deepEqual(mine.map((x) => x.project), ["en/my-first"]);
  assert.equal((await mate.call("POST", "videos/cancel", { run: mine[0].run })).status, 200); assert.equal((await mate.call("POST", "videos/retry", { project: "en/my-first" })).status, 200);
  assert.ok((await boss.call("GET", "videos")).d.videos.length > 5);
  assert.equal((await boss.call("POST", "team/decline", { key: "usama-tech" })).status, 200); assert.ok(!w.secrets.YT_REFRESH_TOKEN_USAMA_TECH);
  assert.equal((await mate.call("POST", "videos", { ...v, name: "again" })).status, 403); assert.equal((await mate.call("POST", "videos/retry", { project: "en/my-first" })).status, 403);
});
test("a new password or removal signs the teammate out at once, also after re-adding", async () => {
  const { boss, mate, password } = await studio(); await boss.call("POST", "team/reset", { key: "usama-yt" });
  assert.equal((await mate.call("GET", "info")).status, 401); assert.equal((await mate.call("GET", "me")).d.signedIn, false);
  const p2 = (await boss.call("GET", "team")).d.members[0].password; assert.notEqual(p2, password); assert.equal((await mate.call("POST", "login", { password: p2.toUpperCase() })).status, 200);
  await boss.call("POST", "team/remove", { key: "usama-yt" }); assert.equal((await mate.call("GET", "videos")).status, 401);
  await boss.call("POST", "team/add", { name: "USAMA YT" }); assert.equal((await mate.call("GET", "videos")).status, 401); assert.equal((await mate.call("POST", "login", { password: p2 })).status, 401);
  assert.equal((await boss.call("GET", "info")).status, 200);
});
