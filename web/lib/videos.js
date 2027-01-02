import { UserError } from "./config.js";
import * as ch from "./channels.js";
import { open, seal } from "./session.js";
import { uses } from "./team.js";
import { VOICES } from "./voices.js";

export const LANGS = { en: "English", es: "Spanish", ur: "Urdu" };
export const MAX_AUDIO_MINUTES = 90;
export const MAX_PIECE = 4 * 1024 * 1024; // Vercel accepts 4.5 MB per request
const PROJECT = /^(en|es|ur)\/[A-Za-z0-9_-]{1,80}$/;
const clean = (s) => String(s || "").split(/\s+/).filter(Boolean).join(" ").slice(0, 60);
const json = (s) => { try { return JSON.parse(s); } catch { return null; } };

// "2026-12-30 18:00" on the clock of the timezone the workflow uses.
export function planned(iso, timezone) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d)) throw new UserError("That publish time isn't a valid date.");
  if (d < Date.now() + 30 * 60000) throw new UserError("Choose a publish time later than that, or don't schedule it.");
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hourCycle: "h23", year: "numeric",
    month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}
// ...and back to a moment, for the browser to show in its own time.
export function moment(text, timezone) {
  const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d{1,2}):(\d\d)$/.exec(text || "");
  if (!m) return null;
  const want = Date.UTC(m[1], m[2] - 1, m[3], m[4], m[5]);
  let t = want;
  for (let i = 0; i < 2; i++) {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hourCycle: "h23", year: "numeric",
      month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(t).map((x) => [x.type, x.value]));
    t += want - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  }
  return new Date(t).toISOString();
}

// ------------------------------------------------------------------ uploads
// Recordings wait in a draft release (only you can see it) until the workflow
// collects them; nothing big has to pass through a commit.
const mark = (who) => `-by-${who.owner ? "owner" : `team-${who.key}`}`;
async function ownUpload(gh, who, id) {
  if (who.owner) return;
  const r = await gh.call("GET", `/releases/${id}`, null, { ok404: true });
  if (!r?.draft || !r.tag_name.startsWith("upload-") || !r.tag_name.endsWith(mark(who))) throw new UserError("That isn't your upload.", 403);
}
export async function startUpload(gh, who, project) {
  // say so before anything big is sent
  if (PROJECT.test(project || "") && (await gh.projectNames([project.split("/")[0]])).includes(project)) throw new UserError("There is already a video with this name. Choose another name.", 409);
  const old = (await gh.call("GET", "/releases?per_page=50")).filter((r) => r.draft && r.tag_name.startsWith("upload-") &&
    Date.now() - new Date(r.created_at) > 3 * 86400000);
  await Promise.all(old.map((r) => gh.call("DELETE", `/releases/${r.id}`, null, { ok404: true })));
  const r = await gh.call("POST", "/releases", { tag_name: `upload-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${mark(who)}`,
    name: "Upload in progress", body: "Files sent from the web dashboard. Removed automatically.", draft: true });
  return { upload: r.id };
}
export async function piece(gh, who, id, name, bytes) {
  if (!/^\d+$/.test(id || "") || !/^(audio|cutout)\.\d{3}$/.test(name || "")) throw new UserError("Bad upload.");
  if (!bytes.byteLength || bytes.byteLength > MAX_PIECE) throw new UserError("That piece of the upload has the wrong size.");
  await ownUpload(gh, who, id);
  await gh.putAsset(id, name, bytes);
  return {};
}

// ------------------------------------------------------------------- create
export async function create(gh, c, who, b) {
  if (!LANGS[b.lang]) throw new UserError("Choose a language.");
  const name = ch.plain(b.name).slice(0, 60).replace(/-+$/, "");
  if (name.length < 2) throw new UserError("Give the video a name (letters and numbers, at least 2).");
  const title = [...String(b.name).split(/\s+/).filter(Boolean).join(" ")].slice(0, 100).join("").trim(); // word for word on YouTube
  if (/[<>]/.test(title)) throw new UserError("YouTube doesn't allow < or > in a title.");
  const project = `${b.lang}/${name}`, dir = `projects/${project}`;
  const when = planned(b.publish_at, c.timezone);
  const settings = { channel: String(b.channel || "default"), title }, files = {};
  const text = String(b.text || "").replaceAll("\r\n", "\n").trim();
  if (b.mode === "script") {
    if (text.split(/\s+/).length < 8) throw new UserError("The script is empty or too short.");
    files["script.txt"] = text + "\n";
  } else if (b.mode === "link") {
    if (!/^https?:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\/\S+$/.test(text)) throw new UserError("Paste a YouTube video link.");
    files["source.txt"] = text + "\n" + (b.documentary ? "documentary\n" : "");
  } else if (b.mode === "speaker") {
    const { id, audio, cutout } = b.upload || {};
    if (!(Number.isInteger(id) && audio > 0 && cutout > 0)) throw new UserError("Add the audio and the cutout first.");
    await ownUpload(gh, who, id);
    const have = new Set();
    for (let page = 1; page <= 10; page++) {
      const list = await gh.call("GET", `/releases/${id}/assets?per_page=100&page=${page}`);
      list.forEach((a) => a.state === "uploaded" && have.add(a.name));
      if (list.length < 100) break;
    }
    for (const [kind, n] of [["audio", audio], ["cutout", cutout]])
      for (let i = 0; i < n; i++) if (!have.has(`${kind}.${String(i).padStart(3, "0")}`)) throw new UserError(`Part of the ${kind} didn't arrive. Try again.`);
    Object.assign(settings, { format: "speaker", speaker: clean(b.speaker), watermark: clean(b.watermark), side: b.side === "right" ? "right" : "left" });
    if (/^#[0-9a-f]{6}$/i.test(b.accent || "")) settings.accent = b.accent;
    files["upload.json"] = JSON.stringify({ release: id, audio, cutout }) + "\n";
  } else throw new UserError("Choose what the video starts from.");
  if (b.mode !== "speaker" && b.voice) { // none: the language's usual voice
    if (!VOICES[b.lang].some((v) => v.id === b.voice)) throw new UserError("Choose a voice for this language.");
    settings.voice = b.voice;
  }
  files["video.json"] = JSON.stringify(settings, null, 2) + "\n";

  let channel;
  await gh.commit(`auto: ${project}${when ? ` ${when}` : ""}`, async () => {
    if ((await gh.projectNames([b.lang])).includes(project)) throw new UserError(`There is already a video called "${name}". Choose another name.`, 409);
    channel = ch.parse((await gh.files([ch.FILE]))[ch.FILE]).find((x) => x.key === settings.channel);
    if (!channel || !uses(who, channel)) throw new UserError(channel?.pending && who.key === channel.owner ? "This channel is waiting for approval." : "You can't use that channel. Reload the page.", 403);
    return Object.fromEntries(Object.entries(files).map(([f, t]) => [`${dir}/${f}`, t]));
  });
  return { project, channel: channel.name };
}

// Is this project's channel one they may use?
async function allowed(gh, who, project) {
  const path = `projects/${project}/video.json`, files = await gh.files([ch.FILE, path]), key = json(files[path])?.channel || "default";
  const channel = ch.parse(files[ch.FILE]).find((x) => x.key === key);
  if (!channel || !uses(who, channel)) throw new UserError(who.owner ? "Its channel isn't approved or was removed." : "That isn't your video.", 403);
}
export async function retry(gh, c, who, b) {
  if (!PROJECT.test(b.project || "")) throw new UserError("Unknown video.");
  const when = planned(b.publish_at, c.timezone);
  await gh.commit(`auto: ${b.project}${when ? ` ${when}` : ""}`, async () => {
    if (!(await gh.projectNames([b.project.split("/")[0]])).includes(b.project)) throw new UserError("That video isn't in the repo any more.");
    await allowed(gh, who, b.project);
    return {};
  });
  return { project: b.project };
}
export async function cancel(gh, who, b) {
  if (!Number.isInteger(b.run)) throw new UserError("Unknown run.");
  if (!who.owner) {
    const run = await gh.call("GET", `/actions/runs/${b.run}`, null, { ok404: true }), m = /^auto:\s*(\S+)/.exec(run?.display_title || "");
    if (!m || !PROJECT.test(m[1])) throw new UserError("That isn't your video.", 403);
    await allowed(gh, who, m[1]);
  }
  await gh.call("POST", `/actions/runs/${b.run}/cancel`);
  return {};
}

// --------------------------------------------------------------------- list
export const STAGES = ["Getting ready", "Words and voice", "Matching clips", "Rendering", "Uploading"];
export function stage(job, step = "") {
  if (job === "render") return /release|youtube|record|summary/i.test(step) ? 4 : 3;
  if (/step 2|save picks/i.test(step)) return 2;
  if (/step 0|step 1|speech/i.test(step)) return 1;
  return 0;
}

// Where a run is now: its job list, plus the numbers tools/progress.py reports.
const PART = { listen: 1, clips: 2, download: 3, scenes: 3, final: 3 };
async function now(gh, run, sha, started) {
  const [found, notes] = await Promise.all([gh.call("GET", `/actions/runs/${run}/jobs`, null, { live: true }),
    sha ? gh.call("GET", `/commits/${sha}/statuses?per_page=5`, null, { live: true }).catch(() => []) : []]); // the numbers are extra
  const jobs = found.jobs || [], job = jobs.find((j) => j.status === "in_progress") || jobs.filter((j) => j.status === "completed").at(-1);
  const at = job ? stage(job.name, (job.steps || []).find((s) => s.status === "in_progress")?.name) : 0;
  const note = (Array.isArray(notes) ? notes : []).find((n) => n.context === "studio"), p = json(note?.description);
  const fits = p && PART[p.part] === at && p.of > 0 && new Date(note.created_at) >= new Date(started);
  return { stage: at, progress: fits ? { part: p.part, done: Math.min(+p.done || 0, +p.of), of: +p.of } : null,
    over: jobs.length > 0 && jobs.every((j) => j.status === "completed") };
}
// The quick look every few seconds. A ticket comes from list(), which already
// checked whose video it is, and works only for the person it was made for.
export async function live(gh, c, who, tickets) {
  const mine = (Array.isArray(tickets) ? tickets : []).slice(0, 12).map((t) => open(c, t, "live")).filter((t) => t && t.by === (who.key || ""));
  const runs = await Promise.all(mine.map(async (t) => {
    try { return { run: t.run, ...(await now(gh, t.run, t.sha, t.started)) }; } catch { return null; }
  }));
  return { runs: runs.filter(Boolean) };
}

const QUIET = ["Process completed with exit code", "Node.js 20 is deprecated", "ubuntu-latest label"];
async function reason(gh, jobs) {
  const job = jobs.find((j) => j.conclusion === "failure");
  if (!job) return null;
  const step = (job.steps || []).find((s) => s.conclusion === "failure")?.name || job.name;
  let note = "";
  try {
    const notes = await gh.call("GET", `/check-runs/${job.id}/annotations`, null, { live: true });
    const a = notes.find((n) => n.annotation_level === "failure" && n.message && !QUIET.some((q) => n.message.startsWith(q)));
    if (a) note = `${a.title ? a.title + "\n" : ""}${a.message}`.trim();
  } catch { /* the step's name still helps */ }
  return { step, message: note.length > 900 ? "..." + note.slice(-900) : note };
}

// What tools/auto_retry.py decided about a run that failed.
async function next(gh, v) {
  const notes = await gh.call("GET", `/commits/${v.sha}/statuses?per_page=10`, null, { live: true }).catch(() => []);
  const d = json((Array.isArray(notes) ? notes : []).find((n) => n.context === "studio-retry")?.description);
  if (d?.run === v.run && d.a === v.attempt) return d.stop ? { stop: d.stop } : { at: new Date(d.due * 1000).toISOString(), number: d.try, of: d.of, quota: d.why === "quota" };
  return Date.now() - new Date(v.updated) < 4 * 60000 ? { checking: true } : null;
}

export async function list(gh, c, who) {
  const runs = (await gh.call("GET", "/actions/workflows/auto.yml/runs?per_page=100", null, { live: true })).workflow_runs || [];
  const seen = new Set();
  let latest = [];
  for (const r of runs) {
    const m = /^auto:\s*(\S+)\s*(.*)$/.exec((r.display_title || "").split("\n")[0].trim());
    if (!m || r.conclusion === "skipped" || !PROJECT.test(m[1]) || seen.has(m[1])) continue;
    seen.add(m[1]);
    latest.push({ project: m[1], publish_at: moment(m[2], c.timezone), run: r.id, attempt: r.run_attempt || 1, sha: r.head_sha, number: r.run_number, url: r.html_url,
      status: r.status, conclusion: r.conclusion, started: r.run_started_at || r.created_at, updated: r.updated_at });
    if (who.owner && latest.length >= 24) break;
  }
  if (!who.owner) {
    const path = (v) => `projects/${v.project}/video.json`, files = await gh.files([ch.FILE, ...latest.map(path)]);
    const mine = new Set(ch.parse(files[ch.FILE]).filter((x) => uses(who, x)).map((x) => x.key));
    latest = latest.filter((v) => mine.has(json(files[path(v)])?.channel || "default")).slice(0, 24);
  }
  const names = ["video.json", "youtube_upload.json", "auto_pick_report.json"];
  const [texts] = await Promise.all([
    gh.files(latest.flatMap((v) => names.map((n) => `projects/${v.project}/${n}`))),
    ...latest.map(async (v, i) => {
      const busy = v.status !== "completed";
      if (!busy && !(v.conclusion === "failure" && i < 8)) return;
      try {
        if (!busy) {
          [v.failure, v.retry] = await Promise.all([gh.call("GET", `/actions/runs/${v.run}/jobs`, null, { live: true }).then((r) => reason(gh, r.jobs || [])), next(gh, v)]);
          return;
        }
        v.live = seal(c, { kind: "live", by: who.key || "", run: v.run, sha: v.sha, started: v.started }, 7200);
        const { stage: at, progress } = await now(gh, v.run, v.sha, v.started);
        Object.assign(v, { stage: at, progress });
      } catch { v.stage = 0; }
    }),
  ]);
  for (const v of latest) {
    delete v.sha;
    const [set, up, rep] = names.map((n) => json(texts[`projects/${v.project}/${n}`]));
    v.channel = set?.channel || "default";
    if (set?.title) v.title = String(set.title);
    v.speaker = set?.format === "speaker" ? { side: set.side, accent: set.accent, name: set.speaker || "" } : null;
    // an older upload record says nothing about a run that failed since
    if (up && v.conclusion === "success") v.youtube = { url: up.url, studio: up.studio, title: up.title, publish_at: up.publish_at };
    if (rep?.needs_review && v.conclusion === "success") v.review = rep.reasons || ["Some clips were weak matches"];
    if (v.conclusion === "success") v.file = `https://github.com/${c.repo}/releases/tag/video-${v.project.replace("/", "-")}-${v.number}`;
    if (v.speaker) v.cutout = `https://raw.githubusercontent.com/${c.repo}/${c.branch}/projects/${v.project}/cutout.png`;
  }
  return { videos: latest, stages: STAGES };
}
