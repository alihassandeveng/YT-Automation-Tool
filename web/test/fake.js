// A small GitHub, Google and YouTube for tests: nothing here reaches the internet.
import nacl from "tweetnacl";
import { blake2b } from "blakejs";

export const ENV = { APP_PASSWORD: "correct horse battery", GITHUB_TOKEN: "t0k", GITHUB_REPO: "me/studio", GOOGLE_CLIENT_ID: "web-id", GOOGLE_CLIENT_SECRET: "web-secret" };
const ago = (min) => new Date(Date.now() - min * 60000).toISOString();

export function world() {
  const keys = nacl.box.keyPair(), w = { files: {}, commits: [], releases: {}, assets: {}, secrets: { YT_REFRESH_TOKEN: ago(60000), YT_REFRESH_TOKEN_RENACE: ago(300) }, values: {}, dispatched: [], cancelled: [], clash: 0, next: 100,
    login: { title: "RENACE CON FUERZA", id: "UC_R" }, runs: [], jobs: {}, notes: {}, checks: [] };
  const trees = {}, json = (d, status = 200) => new Response(status === 204 ? null : JSON.stringify(d), { status });
  let head = "h0"; trees.h0 = {};
  w.files["tools/channels.json"] = JSON.stringify([{ key: "default", name: "EXTREME EARTH LIFE", channel_id: null }, { key: "renace", name: "RENACE CON FUERZA", channel_id: "UC_R" }]);

  w.fetch = async (url, o = {}) => {
    const u = new URL(url), m = o.method || "GET";
    if (u.host === "oauth2.googleapis.com") {
      const f = new URLSearchParams(o.body);
      if (f.get("code") === "old") return json({ error: "invalid_grant" }, 400);
      return json({ access_token: "a", refresh_token: "refresh-1", scope: f.get("code") === "untick" ? "x" : "https://www.googleapis.com/auth/youtube.upload" });
    }
    if (u.host === "www.googleapis.com") return json({ items: w.login ? [{ id: w.login.id, snippet: { title: w.login.title } }] : [] });
    if (o.headers?.Authorization !== "Bearer t0k") return json({ message: "Bad credentials" }, 401);
    if (u.host === "uploads.github.com") {
      const id = u.pathname.split("/")[5], name = u.searchParams.get("name"), list = w.assets[id];
      if (list.some((a) => a.name === name)) return json({}, 422);
      list.push({ id: w.next++, name, state: "uploaded", bytes: Buffer.from(o.body) }); return json({}, 201);
    }
    if (u.pathname === "/graphql") {
      const repository = {};
      for (const [, alias, expr] of JSON.parse(o.body).query.matchAll(/(\w+): object\(expression: "main:([^"]+)"\)/g)) {
        const kids = new Set(Object.keys(w.files).filter((p) => p.startsWith(expr + "/")).map((p) => p.slice(expr.length + 1).split("/")[0]));
        repository[alias] = expr in w.files ? { text: w.files[expr] } : kids.size ? { entries: [...kids].map((name) => ({ name, type: "tree" })) } : null;
      }
      return json({ data: { repository } });
    }
    const p = u.pathname.replace("/repos/me/studio", ""), b = typeof o.body === "string" ? JSON.parse(o.body) : null; let x;
    if (p === "/git/ref/heads/main") return json({ object: { sha: head } });
    if ((x = /^\/git\/commits\/(\w+)$/.exec(p))) return json({ tree: { sha: "t" + x[1] } });
    if (p === "/git/trees") { const sha = "T" + w.next++; trees[sha] = Object.fromEntries(b.tree.map((t) => [t.path, t.content])); return json({ sha }); }
    if (p === "/git/commits") { const sha = "c" + w.next++; trees[sha] = { ...b, files: trees[b.tree] || {} }; return json({ sha }); }
    if (p === "/git/refs/heads/main") {
      if (w.clash-- > 0) return json({ message: "Update is not a fast forward" }, 422);
      if (trees[b.sha].parents[0] !== head) return json({ message: "Update is not a fast forward" }, 422);
      head = b.sha; Object.assign(w.files, trees[b.sha].files); w.commits.push({ message: trees[b.sha].message, files: trees[b.sha].files });
      const q = /^auto: (\S+)/.exec(trees[b.sha].message);
      if (q) { const id = w.next++; w.runs.unshift({ id, run_number: id, display_title: trees[b.sha].message, status: "in_progress", conclusion: null, html_url: "#", created_at: ago(0) }); w.jobs[id] = [{ name: "prepare", status: "in_progress", steps: [{ name: "Install", status: "in_progress" }] }]; }
      return json({});
    }
    if (p === "/releases" && m === "POST") { const id = w.next++; w.releases[id] = { id, ...b, created_at: ago(0) }; w.assets[id] = []; return json(w.releases[id], 201); }
    if (p === "/releases") return json(Object.values(w.releases));
    if ((x = /^\/releases\/(\d+)\/assets$/.exec(p))) return json((w.assets[x[1]] || []).slice((u.searchParams.get("page") - 1) * 100).slice(0, 100).map(({ bytes, ...a }) => a));
    if ((x = /^\/releases\/assets\/(\d+)$/.exec(p))) { for (const k in w.assets) w.assets[k] = w.assets[k].filter((a) => a.id !== +x[1]); return json(null, 204); }
    if ((x = /^\/releases\/(\d+)$/.exec(p)) && m === "GET") return w.releases[x[1]] ? json(w.releases[x[1]]) : json({}, 404);
    if ((x = /^\/releases\/(\d+)$/.exec(p))) { delete w.releases[x[1]]; return json(null, 204); }
    if (p === "/actions/secrets/public-key") return json({ key: Buffer.from(keys.publicKey).toString("base64"), key_id: "k" });
    if (p === "/actions/secrets") return json({ secrets: Object.entries(w.secrets).map(([name, updated_at]) => ({ name, updated_at })) });
    if ((x = /^\/actions\/secrets\/(\w+)$/.exec(p)) && m === "DELETE") { delete w.secrets[x[1]]; delete w.values[x[1]]; return json(null, 204); }
    if ((x = /^\/actions\/secrets\/(\w+)$/.exec(p))) {
      const box = Buffer.from(b.encrypted_value, "base64"), from = box.subarray(0, 32), nonce = blake2b(Buffer.concat([from, keys.publicKey]), undefined, 24);
      w.values[x[1]] = Buffer.from(nacl.box.open(new Uint8Array(box.subarray(32)), nonce, new Uint8Array(from), keys.secretKey)).toString(); w.secrets[x[1]] = ago(0); return json(null, 204);
    }
    if (p === "/actions/workflows/auto.yml/runs") return json({ workflow_runs: w.runs });
    if (p === "/actions/workflows/yt-check.yml/runs") return json({ workflow_runs: w.checks });
    if (p === "/actions/workflows/yt-check.yml/dispatches") { w.dispatched.push(b.inputs.channel); w.checks.unshift({ display_title: `YouTube connection check: ${b.inputs.channel}`, status: "in_progress", conclusion: null, created_at: ago(0), html_url: "#" }); return json(null, 204); }
    if ((x = /^\/actions\/runs\/(\d+)\/jobs$/.exec(p))) return json({ jobs: w.jobs[x[1]] || [] });
    if ((x = /^\/commits\/(\w+)\/statuses$/.exec(p))) return w.statuses?.[x[1]] ? json(w.statuses[x[1]]) : json({}, 403);
    if ((x = /^\/actions\/runs\/(\d+)$/.exec(p))) { const run = w.runs.find((q) => q.id === +x[1]); return run ? json(run) : json({}, 404); }
    if ((x = /^\/actions\/runs\/(\d+)\/cancel$/.exec(p))) { w.cancelled.push(+x[1]); Object.assign(w.runs.find((r) => r.id === +x[1]), { status: "completed", conclusion: "cancelled" }); return json({}, 202); }
    if ((x = /^\/check-runs\/(\d+)\/annotations$/.exec(p))) return json(w.notes[x[1]] || []);
    return json({ message: `fake GitHub has no ${m} ${p}` }, 404);
  };

  w.team = () => { w.files["tools/team.json"] = JSON.stringify([{ key: "usama-yt", name: "USAMA YT", version: "v1" }]); const c = JSON.parse(w.files["tools/channels.json"]); c.push({ key: "usama-tech", name: "Usama Tech", channel_id: "UC_U", owner: "usama-yt", pending: true }); w.files["tools/channels.json"] = JSON.stringify(c); w.secrets.YT_REFRESH_TOKEN_USAMA_TECH = ago(3); return w; };
  w.sample = () => {
    const add = (id, project, at, o, files = {}) => { w.runs.push({ id, run_number: id, display_title: `auto: ${project}${at ? " " + at : ""}`, html_url: "#", status: "completed", conclusion: "success", created_at: ago((60 - id) * 90), ...o }); for (const [f, d] of Object.entries(files)) w.files[`projects/${project}/${f}`] = JSON.stringify(d); };
    const talk = (side) => ({ channel: "renace", format: "speaker", side, speaker: "Ana Torres" }), up = (title, publish_at = null) => ({ url: "https://youtu.be/x", studio: "https://studio.youtube.com/video/x/edit", title, publish_at });
    add(59, "es/como-soltar-el-pasado", "2027-01-03 18:00", { status: "in_progress", conclusion: null, head_sha: "abc59", created_at: ago(4) }, { "video.json": talk("right") });
    w.jobs[59] = [{ name: "check", status: "completed" }, { name: "prepare", status: "in_progress", steps: [{ name: "Step 2: auto-match clips", status: "in_progress" }] }];
    w.statuses = { abc59: [{ context: "studio", created_at: ago(0), description: '{"part":"clips","done":12,"of":40}' }] };
    add(58, "es/las-parejas-se-construyen", "", {}, { "video.json": talk("left"), "youtube_upload.json": up("Las parejas no se buscan, se construyen") });
    add(57, "en/andes-survivors", "2026-12-30 18:00", {}, { "video.json": { channel: "default" }, "youtube_upload.json": up("They were presumed dead. Then 16 survivors came back"), "auto_pick_report.json": { needs_review: true, reasons: ["74% of the shots are weak matches"] } });
    add(56, "en/coldest-place", "2027-01-02 18:00", {}, { "video.json": { channel: "default" }, "youtube_upload.json": up("A day in the life of a family in the coldest place on Earth", "2027-01-02T13:00:00Z") });
    add(55, "es/vence-el-miedo", "2026-12-31 18:00", { conclusion: "failure" }, { "video.json": talk("right") });
    w.jobs[55] = [{ id: 900, name: "prepare", conclusion: "failure", steps: [{ name: "Step 2: auto-match clips", conclusion: "failure" }] }]; w.notes[900] = [{ annotation_level: "failure", title: "Preparing the video failed", message: "Gemini quota is used up for today." }, { annotation_level: "failure", message: "Process completed with exit code 1." }];
    w.runs.push({ id: 1, display_title: "Fix a typo", conclusion: "skipped", status: "completed" });
    return w;
  };
  return w;
}
