import { config, missing, UserError } from "./config.js";
import * as ch from "./channels.js";
import { github } from "./github.js";
import * as s from "./session.js";
import * as v from "./videos.js";

const reply = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status,
  headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers } });
const go = (to, cookies = []) => {
  const h = new Headers({ Location: to, "Cache-Control": "no-store" });
  cookies.forEach((c) => h.append("Set-Cookie", c));
  return new Response(null, { status: 302, headers: h });
};
let fails = []; // wrong passwords seen by this server in the last 10 minutes

export async function handle(request, { env = process.env, fetchFn = fetch } = {}) {
  const url = new URL(request.url), c = config(env);
  const route = (url.searchParams.get("r") ?? url.pathname.replace(/^\/api\/?/, "")).replace(/^\/+|\/+$/g, "");
  const secure = !["localhost", "127.0.0.1"].includes(url.hostname);
  const origin = `${secure ? "https:" : url.protocol}//${url.host}`;
  const at = `${request.method} ${route}`;
  try {
    const need = missing(c);
    if (at === "GET me") return reply({ ok: true, setup: need, signedIn: !need.length && s.signedIn(c, request) });
    if (need.length) throw new UserError("The dashboard isn't set up yet.", 503);
    // a page on another site can't add this header
    if (request.method !== "GET" && request.headers.get("x-studio") !== "1") throw new UserError("Bad request.", 403);

    if (at === "POST login") {
      fails = fails.filter((t) => Date.now() - t < 600000);
      if (fails.length >= 10) throw new UserError("Too many wrong passwords. Wait 10 minutes.", 429);
      const { password } = await request.json();
      if (!s.samePassword(c, password)) {
        fails.push(Date.now());
        await new Promise((r) => setTimeout(r, 700));
        throw new UserError("That password isn't right.", 401);
      }
      const n = s.newSession(c);
      return reply({ ok: true }, 200, { "Set-Cookie": s.cookie("studio", n.value, n.seconds, secure) });
    }
    if (!s.signedIn(c, request)) {
      if (route.startsWith("google/")) return go("/");
      throw new UserError("Sign in first.", 401);
    }
    if (at === "POST logout") return reply({ ok: true }, 200, { "Set-Cookie": s.cookie("studio", "", 0, secure) });

    const gh = github(c, fetchFn), redirect = `${origin}/api/google/callback`;
    if (at === "GET info") {
      const [files, names] = await Promise.all([gh.files([ch.FILE]), gh.projectNames(Object.keys(v.LANGS))]);
      return reply({ ok: true, channels: ch.parse(files[ch.FILE]).map((x) => ({ key: x.key, name: x.name, id: x.channel_id })), names,
        langs: v.LANGS, max_audio_minutes: v.MAX_AUDIO_MINUTES, repo: c.repo, google: !!(c.googleId && c.googleSecret), redirect });
    }
    if (at === "GET videos") return reply({ ok: true, ...(await v.list(gh, c)) });
    if (at === "POST upload/start") return reply({ ok: true, ...(await v.startUpload(gh)) });
    if (at === "POST upload") return reply({ ok: true, ...(await v.piece(gh, url.searchParams.get("id"), url.searchParams.get("name"), await request.arrayBuffer())) });
    if (at === "POST videos") return reply({ ok: true, ...(await v.create(gh, c, await request.json())) });
    if (at === "POST videos/retry") return reply({ ok: true, ...(await v.retry(gh, c, await request.json())) });
    if (at === "POST videos/cancel") return reply({ ok: true, ...(await v.cancel(gh, await request.json())) });

    if (at === "GET channels") {
      const [files, secrets, checks] = await Promise.all([gh.files([ch.FILE]), gh.call("GET", "/actions/secrets?per_page=100"),
        gh.call("GET", "/actions/workflows/yt-check.yml/runs?event=workflow_dispatch&per_page=30")]);
      const have = new Map(secrets.secrets.map((x) => [x.name, x.updated_at]));
      return reply({ ok: true, channels: ch.parse(files[ch.FILE]).map((x) => {
        const run = checks.workflow_runs.find((r) => (r.display_title || "").endsWith(`: ${x.key}`));
        return { key: x.key, name: x.name, id: x.channel_id, connected: have.get(ch.secretName(x.key)) || null,
          check: run && { status: run.status, conclusion: run.conclusion, at: run.created_at, url: run.html_url } };
      }) });
    }
    if (at === "POST channels/test") {
      const { key } = await request.json();
      if (!ch.parse((await gh.files([ch.FILE]))[ch.FILE]).some((x) => x.key === key)) throw new UserError("Unknown channel.");
      await gh.call("POST", "/actions/workflows/yt-check.yml/dispatches", { ref: c.branch, inputs: { channel: key } });
      return reply({ ok: true });
    }
    if (at === "GET google/start") {
      if (!c.googleId || !c.googleSecret) return go("/#/channels?error=" + encodeURIComponent("Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in Vercel first."));
      const g = ch.googleStart(c, redirect);
      return go(g.url, [s.cookie("google", s.seal(c, { kind: "google", state: g.state, verifier: g.verifier }, 1800), 1800, secure)]);
    }
    if (at === "GET google/callback") {
      const done = s.cookie("google", "", 0, secure);
      try {
        const mine = s.open(c, s.cookies(request).google, "google"), q = url.searchParams;
        if (q.get("error")) throw new UserError(q.get("error") === "access_denied" ? "You cancelled the Google sign-in." : `Google said: ${q.get("error")}`);
        if (!mine || mine.state !== q.get("state")) throw new UserError("That sign-in expired. Connect the channel again.");
        const login = await ch.googleFinish(c, q.get("code") || "", mine.verifier, redirect, fetchFn);
        const key = ch.keyFor(ch.parse((await gh.files([ch.FILE]))[ch.FILE]), login.name, login.id);
        // The login only works with the Google client that made it, so the
        // secret holds all three (tools/youtube_upload.py reads both forms).
        await gh.putSecret(ch.secretName(key), JSON.stringify({ client_id: c.googleId, client_secret: c.googleSecret, refresh_token: login.refresh }));
        const items = ch.parse((await gh.files([ch.FILE]))[ch.FILE]), known = items.find((x) => x.key === key);
        if (!known || known.name !== login.name || known.channel_id !== login.id) {
          await gh.commit("Update the YouTube channel list", async () =>
            ({ [ch.FILE]: ch.upsert(ch.parse((await gh.files([ch.FILE]))[ch.FILE]), key, login.name, login.id) }));
        }
        return go("/#/channels?connected=" + encodeURIComponent(login.name), [done]);
      } catch (e) {
        if (!(e instanceof UserError)) console.error(e);
        return go("/#/channels?error=" + encodeURIComponent(e instanceof UserError ? e.message : "Something went wrong. Connect again."), [done]);
      }
    }
    throw new UserError("Not found.", 404);
  } catch (e) {
    if (e instanceof UserError) return reply({ ok: false, error: e.message }, e.status);
    if (e instanceof SyntaxError) return reply({ ok: false, error: "Bad request." }, 400);
    console.error(at, e);
    return reply({ ok: false, error: "Something went wrong on the server. Try again." }, 500);
  }
}
