const app = document.getElementById("app");
const $ = (q, el = document) => el.querySelector(q);
const $$ = (q, el = document) => [...el.querySelectorAll(q)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const COLORS = ["#17A3D6", "#F23D8F", "#12A85A", "#5340FF", "#F0860A", "#C22BC9", "#0E9C96", "#E5432D"];
let signOut, info = null, leave = null;

/* ------------------------------------------------------------- helpers */
async function api(path, body, raw) {
  let r;
  try {
    r = await fetch("/api/" + path, body === undefined ? {} : { method: "POST", headers: { "x-studio": "1", "Content-Type": raw ? "application/octet-stream" : "application/json" }, body: raw ? body : JSON.stringify(body) });
  } catch { throw Object.assign(new Error("No connection. Check the internet and try again."), { offline: true }); }
  const d = await r.json().catch(() => null);
  if (r.status === 401 && path !== "login") { info = null; door(); throw Object.assign(new Error("Sign in first."), { gone: true }); }
  if (!d?.ok) throw Object.assign(new Error(d?.error || `The server didn't answer properly (${r.status}). Try again.`), { status: r.status });
  return d;
}
let toastTimer;
function toast(text) { const t = $("#toast"); t.textContent = text; t.classList.add("on"); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("on"), 4200); }
const color = (key) => COLORS[Math.max(0, (info?.channels || []).findIndex((c) => c.key === key)) % COLORS.length];
const channelName = (key) => (info?.channels || []).find((c) => c.key === key)?.name || key;
const plain = (s) => (s || "").normalize("NFKD").replace(/[^\x00-\x7f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "");
const when = (iso) => new Date(iso).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const length = (min) => min < 1 ? `${Math.round(min * 60)} seconds` : min < 90 ? `${Math.round(min)} minute${Math.round(min) === 1 ? "" : "s"}` : `${(min / 60).toFixed(1)} hours`;
function ago(iso) { const m = (Date.now() - new Date(iso)) / 60000; return m < 1 ? "just now" : m < 60 ? `${Math.round(m)} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; }
const clock = (iso) => { const s = Math.max(0, Math.floor((Date.now() - new Date(iso)) / 1000)), h = Math.floor(s / 3600), p = (n) => String(n).padStart(2, "0"); return h ? `${h}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}` : `${Math.floor(s / 60)}:${p(s % 60)}`; };
// Change only what is different, so nothing blinks, scrolls or restarts.
function morph(a, b) {
  if (a.isEqualNode(b)) return;
  if (a.nodeType === 3 && b.nodeType === 3) { a.data = b.data; return; }
  if (a.nodeName !== b.nodeName || a.nodeType !== 1 || a.nodeName === "BUTTON" || a.childNodes.length !== b.childNodes.length) { a.replaceWith(b); return; }
  for (const x of [...a.attributes]) if (!b.hasAttribute(x.name)) a.removeAttribute(x.name);
  for (const x of b.attributes) if (a.getAttribute(x.name) !== x.value) a.setAttribute(x.name, x.value);
  const kids = [...b.childNodes]; [...a.childNodes].forEach((k, i) => morph(k, kids[i]));
}
function fill(box, html) { const t = box.cloneNode(false); t.innerHTML = html; morph(box, t); return box.isConnected ? box : t; }
// Runs `look` every `every()` ms while the page is open and on screen, and at once when it comes back.
function watch(look, every) {
  let on = true, timer, running = false, again = false, first = true;
  const go = async (soon) => {
    clearTimeout(timer); if (!on || (document.hidden && !first)) return;
    if (running) { again ||= soon === true; return; }
    running = true; first = false; try { await look(() => on); } finally { running = false; }
    if (!on) return;
    if (again) { again = false; return go(); }
    clearTimeout(timer); timer = setTimeout(go, every());
  };
  const back = () => document.hidden ? clearTimeout(timer) : go(), net = () => go();
  document.addEventListener("visibilitychange", back); addEventListener("online", net);
  leave = () => { on = false; clearTimeout(timer); document.removeEventListener("visibilitychange", back); removeEventListener("online", net); };
  return { now: () => go(true), later: (ms) => { clearTimeout(timer); timer = setTimeout(go, ms); } };
}
setInterval(() => { if (!document.hidden) $$("[data-since]").forEach((x) => { const t = clock(x.dataset.since); if (x.textContent !== t) x.textContent = t; }); }, 1000);
const local = (d) => new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
const pretty = (project) => { const s = project.split("/")[1].replaceAll("-", " "); return s[0].toUpperCase() + s.slice(1); };
const icon = {
  videos: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="m10 9 5 3-5 3z" fill="currentColor"/></svg>',
  add: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  channels: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="8" width="18" height="12" rx="3"/><path d="m8 3 4 5 4-5"/></svg>',
  mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
  text: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6h16M4 11h16M4 16h10"/></svg>',
  link: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.700-5.700L12 7M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.700 5.700L12 17"/></svg>',
  team: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="9" cy="8" r="3.500"/><path d="M2.500 20a6.500 6.500 0 0 1 13 0M16 4.800a3.500 3.500 0 0 1 0 6.400M18 14.500a6.500 6.500 0 0 1 3.500 5.500"/></svg>',
  person: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>',
};

/* ------------------------------------------------------------- sign in */
function door(setup = []) {
  leave?.(); leave = null;
  const bars = ["yellow", "cyan", "green", "pink", "blue"].map((b) => `<i style="--b:var(--${b})"></i>`).join("");
  app.innerHTML = `<div class="door"><div class="in">
    <img src="/icon.svg" alt="" width="60" height="60">
    ${setup.length ? `<h1>Almost ready</h1><p class="muted">Add these in Vercel under Settings, Environment Variables. Then open Deployments and redeploy.</p>
      <ul class="need">${setup.map((s) => `<li class="note"><b>${esc(s.name)}</b> ${esc(s.why)}</li>`).join("")}</ul>`
    : `<h1>Video Studio</h1><p class="muted">Send in a talk, a script or a link. A finished video lands on your YouTube channel.</p>
      <form><div class="f"><label for="pw">Password</label><input type="password" id="pw" autocomplete="current-password" required></div>
      <p class="note bad" role="alert" hidden></p><button class="btn big">Sign in</button></form>`}
    </div><div class="test" aria-hidden="true">${bars}</div></div>`;
  $("form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const b = $("form button"), n = $("form .note"); b.disabled = true; n.hidden = true;
    try { await api("login", { password: $("#pw").value }); await start(); }
    catch (x) { n.textContent = x.message; n.hidden = false; b.disabled = false; $("#pw").select(); }
  });
  $("#pw")?.focus();
}

/* ------------------------------------------------------------- frame */
const PAGES = { "": videosPage, new: newPage, channels: channelsPage, team: teamPage };
const badge = () => { const b = $(".count"); if (b) { b.textContent = info.waiting; b.hidden = !info.waiting; } };
function frame() {
  app.innerHTML = `<div class="shell"><aside class="rail"><a class="brand" href="#/"><img src="/icon.svg" alt="">Video Studio</a>
    <nav aria-label="Main"><a href="#/" data-p="">${icon.videos}Videos</a><a href="#/new" data-p="new">${icon.add}New video</a><a href="#/channels" data-p="channels">${icon.channels}Channels</a>${info.owner ? `<a href="#/team" data-p="team">${icon.team}Team<span class="count" hidden></span></a>` : ""}</nav>
    <div class="end">${info.owner ? `<a class="plain" href="https://github.com/${esc(info.repo)}/actions" target="_blank" rel="noopener">GitHub activity</a>` : `<span class="plain">Signed in as ${esc(info.name)}</span>`}<button class="plain out">Sign out</button></div></aside><main></main></div>`;
  badge();
  signOut = async () => { try { await api("logout", {}); } catch { /* the door shows anyway */ } info = null; last = null; door(); };
  $(".rail .out").onclick = signOut;
}
async function route() {
  if (!info) return;
  leave?.(); leave = null;
  const [path, query] = location.hash.replace(/^#\/?/, "").split("?"), page = PAGES[path] && (path !== "team" || info.owner) ? path : "";
  $$(".rail nav a").forEach((a) => a.dataset.p === page ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"));
  scrollTo(0, 0);
  await PAGES[page]($("main"), new URLSearchParams(query));
}
async function start() {
  const me = await api("me");
  if (!me.signedIn) return door(me.setup);
  try { info = await api("info"); }
  catch (e) { if (!e.gone) { app.innerHTML = `<div class="boot"><p class="note bad">${esc(e.message)}</p><p style="margin-top:14px"><button class="btn">Try again</button></p></div>`; $("button").onclick = start; } return; }
  frame(); await route();
}
addEventListener("hashchange", route);

/* ------------------------------------------------------------- videos */
let last = null;
// a teammate starts by connecting a channel, then waits for the owner
const firstStep = () => info.waiting ? `<h2>Waiting for approval</h2><p class="muted">Your channel is connected. When the studio's owner approves it, you can make videos here.</p><a class="btn" href="#/channels">See your channels</a>`
  : `<h2>Connect your channel first</h2><p class="muted">Sign in with the Google account that owns it. The studio's owner then approves it.</p><a class="btn" href="#/channels">Connect a channel</a>`;
function videosPage(main) {
  main.innerHTML = `<div class="head"><div><h1>Your videos</h1><p id="tally">&nbsp;</p></div><a class="btn" href="#/new">${icon.add.replace("<svg", '<svg width="18" height="18"')}New video</a></div><div id="list"><p class="muted">Loading your videos...</p></div>`;
  main.onclick = act;
  if (last) draw(main, last);
  let full = 0, quiet = 0; // when the whole list was last read; failed looks in a row
  const busy = () => (last?.videos || []).filter((v) => v.live);
  // Every 4 seconds: how far each video is. Every 20: the whole list, for new and finished ones.
  const w = watch(async (on) => {
    try {
      if (full && busy().length && Date.now() - full < 20000) {
        const { runs } = await api("videos/live", { tickets: busy().map((v) => v.live) }); if (!on()) return;
        for (const r of runs) { const v = busy().find((x) => x.run === r.run); if (v) { v.status = "in_progress"; Object.assign(v, { stage: r.stage, progress: r.progress }); } }
        if (runs.some((r) => r.over)) full = 0;
      }
      if (!full || !busy().length || Date.now() - full >= 20000) {
        const [d, i] = await Promise.all([api("videos"), info.waiting ? api("info") : info]); if (!on()) return;
        if (i !== info) { info = i; badge(); }
        for (const v of d.videos) {
          const was = last?.videos.find((x) => x.run === v.run);
          if (was && was.status !== "completed" && v.status === "completed") toast(`${v.youtube?.title || v.title || pretty(v.project)}: ${v.conclusion === "success" ? "finished" : v.conclusion === "cancelled" ? "stopped" : again(v) ? "it stopped, and will be tried again by itself" : "it didn't finish"}.`);
        }
        last = d; full = Date.now();
      }
      quiet = 0; draw(main, last);
    } catch (e) {
      if (!on() || e.gone) return;
      quiet++;
      if (!last) $("#list").innerHTML = `<p class="note bad">${esc(e.message)}</p>`; else if (quiet === 3) toast(e.message);
    }
  }, () => Math.min(60000, (busy().length ? 4000 : 20000) * 2 ** Math.min(quiet, 4)));
  main.reload = () => { full = 0; w.later(3000); };
  return w.now();
}
function draw(main, d) {
  const busy = d.videos.filter((v) => v.status !== "completed").length, look = d.videos.filter((v) => v.review || (v.conclusion === "failure" && !again(v))).length, soon = d.videos.filter(again).length;
  $("#tally", main).textContent = !d.videos.length ? "Nothing here yet." : busy || look || soon ? [busy && `${busy} being made`, soon && `${soon} will be tried again`, look && `${look} ${look === 1 ? "needs" : "need"} you`].filter(Boolean).join(", ") + "." : "Everything is finished.";
  fill($("#list", main), d.videos.length ? `<div class="wall">${d.videos.map((v) => film(v, d.stages)).join("")}</div>`
    : !info.channels.length ? `<div class="empty"><div>${firstStep()}</div><div class="stagebox">${stage()}</div></div>`
    : `<div class="empty"><div><h2>Make your first video</h2><p class="muted">Add a recording and a cutout, or paste a script. The clips, captions and upload are done for you.</p><a class="btn" href="#/new">New video</a></div><div class="stagebox">${stage()}</div></div>`);
}
const PARTS = { listen: (p) => `listening, ${Math.round(p.done / p.of * 100)}%`, clips: (p) => `scene ${p.done} of ${p.of}`, download: (p) => `getting clip ${p.done} of ${p.of}`,
  scenes: (p) => `scene ${p.done} of ${p.of}`, final: (p) => `putting it together, ${p.done}%` };
const again = (v) => v.conclusion === "failure" && Boolean(v.retry?.at || v.retry?.checking); // it goes on by itself
function plan(v) {
  if (!v.retry.at) return "Checking what went wrong. If it can be fixed, it starts again by itself.";
  const t = new Date(v.retry.at), mins = Math.ceil((t - Date.now()) / 60000);
  return `Starts again by itself ${mins <= 1 ? "in a moment" : mins < 60 ? `in about ${mins} minutes` : when(v.retry.at)} (try ${v.retry.number} of ${v.retry.of}).${v.retry.quota ? " A free daily limit is used up, so it may wait for the next day." : ""} Finished work is kept.`;
}
function film(v, stages) {
  const busy = v.status !== "completed", at = busy ? v.stage ?? 0 : v.conclusion === "success" ? 5 : -1, title = v.youtube?.title || v.title || pretty(v.project);
  const right = v.speaker?.side === "right";
  let state, cls;
  if (busy) { cls = "busy"; state = v.status === "in_progress" ? `<b>${esc(stages[at])}</b>, ${v.progress ? PARTS[v.progress.part](v.progress) : `step ${at + 1} of 5`}` : "<b>Waiting to start</b>"; }
  else if (v.conclusion === "success" && v.review) { cls = "look"; state = "<b>Watch it before publishing</b>"; }
  else if (v.conclusion === "success" && v.youtube) { const p = v.youtube.publish_at; cls = "ok"; state = p ? (new Date(p) > Date.now() ? `<b>Goes public ${esc(when(p))}</b>` : "<b>Published</b>") : "<b>On YouTube, private</b>"; }
  else if (v.conclusion === "success") { cls = "look"; state = "<b>Made, but not uploaded</b>"; }
  else if (v.conclusion === "cancelled") { cls = "bad"; state = "<b>Stopped</b>"; }
  else if (again(v)) { cls = "busy"; state = "<b>Will try again by itself</b>"; }
  else { cls = "bad"; state = "<b>It didn't finish</b>"; }
  const ext = 'target="_blank" rel="noopener"', does = [];
  if (v.youtube) does.push(`<a class="btn slim" href="${esc(v.youtube.studio)}" ${ext}>Open in YouTube Studio</a>`, `<a class="btn soft slim" href="${esc(v.youtube.url)}" ${ext}>Watch</a>`);
  else if (v.file) does.push(`<a class="btn soft slim" href="${esc(v.file)}" ${ext}>Get the video file</a>`);
  if (!busy && v.conclusion !== "success") does.push(`<button class="btn slim" data-retry="${esc(v.project)}" data-at="${esc(v.publish_at || "")}">${again(v) ? "Try now" : "Try again"}</button>`);
  if (busy) does.push(`<button class="btn soft slim" data-stop="${v.run}">Stop</button>`);
  if (info.owner && v.url && (busy || v.conclusion !== "success")) does.push(`<a class="btn soft slim" href="${esc(v.url)}" ${ext}>Details</a>`);
  return `<article class="film" style="--c:${color(v.channel)}"><div class="frame"><div class="art"></div>
    ${v.cutout ? `<img class="who" src="${esc(v.cutout)}" alt="" loading="lazy" style="${right ? "right" : "left"}:3%">` : ""}
    <h3 class="words${v.cutout ? "" : " wide"}" title="${esc(title)}" style="${v.cutout ? `${right ? "left" : "right"}:5%` : ""}">${esc(title)}</h3>
    ${at < 5 ? `<div class="bars" aria-hidden="true">${stages.map((_, i) => `<i class="${i < at ? "done" : i === at ? (v.progress ? "part" : "now") : ""}"${i === at && v.progress ? ` style="--p:${(v.progress.done / v.progress.of).toFixed(3)}"` : ""}></i>`).join("")}</div>` : ""}</div>
    <p class="chan"><span class="dot"></span>${esc(channelName(v.channel))}</p>
    <p class="state ${cls}">${state}<span class="muted">, ${busy ? `<time data-since="${esc(v.started)}">${clock(v.started)}</time>` : `started ${esc(ago(v.started))}`}${busy && v.attempt > 1 ? `, try ${v.attempt}` : ""}</span></p>
    ${busy && v.publish_at ? `<p class="small muted">Planned for ${esc(when(v.publish_at))}</p>` : ""}
    ${v.review ? `<div class="note">Uploaded without a publish time: ${esc(v.review.join("; "))}. If it looks good, schedule it in YouTube Studio.</div>` : ""}
    ${again(v) ? `<div class="note">${esc(plan(v))}</div>` : ""}
    ${v.failure ? `<div class="note${again(v) ? "" : " bad"}"><b>Stopped at: ${esc(v.failure.step)}</b>${v.retry?.stop === "tries" ? "<br>It was tried several times without success." : v.retry?.stop === "you" ? "<br>This one needs you: read the message below." : ""}${v.failure.message ? `<pre>${esc(v.failure.message)}</pre>` : ""}</div>` : ""}
    <div class="does">${does.join("")}</div></article>`;
}
async function act(e) {
  const b = e.target.closest("[data-retry],[data-stop]"); if (!b) return;
  const main = $("main"), stop = b.dataset.stop;
  if (stop && !confirm("Stop making this video? You can start it again later.")) return;
  let at = b.dataset.at;
  if (!stop && at && new Date(at) < Date.now() + 2 * 3600000) {
    if (!confirm("Its publish time is too close or has passed. Try again without a publish time? You can schedule it in YouTube Studio.")) return;
    at = "";
  }
  b.disabled = true;
  try {
    await (stop ? api("videos/cancel", { run: +stop }) : api("videos/retry", { project: b.dataset.retry, publish_at: at }));
    toast(stop ? "Stopping it. This takes a moment." : "Started again. It continues where it stopped.");
    main.reload();
  } catch (x) { toast(x.message); b.disabled = false; }
}

/* ------------------------------------------------------------- the stage */
const BARS = 40;
function stage() {
  const h = Array.from({ length: BARS }, (_, i) => (.16 + .5 * Math.abs(Math.sin(i * .62) * Math.cos(i * .23))).toFixed(2));
  return `<div class="stage" style="--c:#17A3D6;--accent:#FFC400"><div class="set"></div><div class="dim"></div>
    <svg class="ghost" viewBox="0 0 560 700" fill="currentColor" aria-hidden="true"><ellipse cx="280" cy="170" rx="118" ry="150"/><path d="M0 700c0-210 90-340 280-340s280 130 280 340z"/></svg><img class="person" alt="" hidden>
    <div class="cap">Hoy empieza <em>tu nueva</em> vida</div><div class="wave">${h.map((x) => `<i style="--h:${x}"></i>`).join("")}</div><div class="name"></div><div class="mark"></div></div>`;
}

/* ------------------------------------------------------------- new video */
function newPage(main) {
  if (!info.channels.length) { main.innerHTML = `<div class="head"><div><h1>New video</h1></div></div><div class="empty"><div>${firstStep()}</div><div class="stagebox">${stage()}</div></div>`; return; }
  const st = { mode: "speaker", audio: null, cutout: null, minutes: 0, sending: false };
  const chans = info.channels.map((c, i) => `<label style="--p:${color(c.key)};--c:${color(c.key)}"><input type="radio" name="channel" value="${esc(c.key)}"${i ? "" : " checked"}><span class="dot"></span><b>${esc(c.name)}</b></label>`).join("");
  main.innerHTML = `<div class="head"><div><h1>New video</h1><p>Fill this in, press the button, and you can close the page.</p></div></div>
  <div class="make"><form novalidate>
    <section><h2>What do you have?</h2><div class="pick" id="mode">
      <label style="--p:#D42A78"><input type="radio" name="mode" value="speaker" checked>${icon.mic}<b>A talk</b><span class="small muted">Audio and a cutout photo</span></label>
      <label style="--p:#0E8FBD"><input type="radio" name="mode" value="script">${icon.text}<b>A script</b><span class="small muted">A voice reads it</span></label>
      <label style="--p:#B77300"><input type="radio" name="mode" value="link">${icon.link}<b>A YouTube link</b><span class="small muted">Rewritten as a new script</span></label></div></section>
    <section><h2>The video</h2><div class="fields">
      <div class="f most"><label for="name">Video name</label><input type="text" id="name" maxlength="80" autocomplete="off" placeholder="e.g. Cómo soltar el pasado"><p class="hint" id="nameh"></p></div>
      <div class="f third"><label for="lang">Language</label><select id="lang">${Object.entries(info.langs).map(([k, n]) => `<option value="${k}"${k === "es" ? " selected" : ""}>${n}</option>`).join("")}</select></div>
      <div class="f half" data-for="speaker"><span class="lab">Audio of the talk</span><div class="drop" id="audio">${icon.mic}<div><b>Choose the audio</b><span>MP3, WAV or M4A, up to ${info.max_audio_minutes} minutes</span></div><input type="file" accept="audio/*,video/mp4,.m4a,.mp3,.wav,.ogg,.opus" aria-label="Audio of the talk"></div><p class="hint bad" hidden></p></div>
      <div class="f half" data-for="speaker"><span class="lab">Cutout of the speaker</span><div class="drop" id="cutout">${icon.person}<div><b>Choose the photo</b><span>PNG with the background removed</span></div><input type="file" accept="image/png,image/webp" aria-label="Cutout of the speaker"></div><p class="hint bad" hidden></p></div>
      <div class="f half" data-for="speaker"><label for="speaker">Speaker name (optional)</label><input type="text" id="speaker" maxlength="60" autocomplete="off" placeholder="e.g. Ana Torres"></div>
      <div class="f half" data-for="speaker"><label for="watermark">Channel name in the corner (optional)</label><input type="text" id="watermark" maxlength="60" autocomplete="off" placeholder="e.g. Renace con fuerza"></div>
      <div class="f most" data-for="speaker"><span class="lab">Speaker stands on the</span><div class="two"><label><input type="radio" name="side" value="left">Left</label><label><input type="radio" name="side" value="right" checked>Right</label></div></div>
      <div class="f third" data-for="speaker"><label for="accent">Highlight colour</label><input type="color" id="accent" value="#FFC400"></div>
      <div class="f half" data-for="script link"><span class="lab">Voice</span><div class="two"><label><input type="radio" name="sex" value="male" checked>Male</label><label><input type="radio" name="sex" value="female">Female</label></div></div>
      <div class="f half" data-for="script link"><label for="voice">Who reads it</label><div class="voice"><select id="voice"></select><button type="button" class="btn soft" id="hear">Listen</button></div></div>
      <div class="f" data-for="script"><label for="script">Script</label><textarea id="script" dir="auto" placeholder="Paste everything the voice should say."></textarea><p class="hint" id="scripth"></p></div>
      <div class="f" data-for="link"><label for="link">YouTube link</label><input type="url" id="link" placeholder="https://www.youtube.com/watch?v=..."><p class="hint">If YouTube blocks the transcript, use a script instead.</p></div>
      <div class="f" data-for="link"><label class="tick"><input type="checkbox" id="documentary">Rewrite it like a documentary</label></div>
      <p class="f small muted" data-for="speaker">The audio and photo are kept in a public GitHub project, so other people can see them. Use only recordings and photos you may publish.</p>
    </div></section>
    <section><h2>Which channel?</h2><div class="pick chans">${chans}</div></section>
    <section><h2>When should it go public?</h2><div class="fields"><div class="f most"><input type="datetime-local" id="when" aria-label="Publish time"><p class="hint" id="whenh"></p></div>
      <div class="f"><label class="tick"><input type="checkbox" id="later">I'll publish it myself. Keep it private.</label></div></div></section>
  </form>
  <aside class="side"><div class="stagebox">${stage()}</div><div class="stagefoot"><span class="small muted" id="stageh">Preview of the finished frame</span><button type="button" class="btn soft slim" id="play" hidden>Play</button></div>
    <dl class="sum"></dl><div class="prog" hidden><i></i></div><p class="note bad" id="err" role="alert" hidden></p><button type="button" class="btn big" id="go">Make the video</button></aside></div>`;
  const form = $("form", main), S = $(".stage", main), val = (id) => $("#" + id, main).value.trim(), one = (n) => $(`[name=${n}]:checked`, form).value;
  $("#when", main).value = local(new Date(new Date(Date.now() + 86400000).setHours(18, 0, 0, 0)));
  try { const k = localStorage.getItem("channel"), r = $$("[name=channel]", form).find((x) => x.value === k); if (r) r.checked = true; } catch { /* private window */ }

  let sample = null; // the voice being listened to
  const hush = () => { sample?.pause(); sample = null; const b = $("#hear", main); if (b) b.textContent = "Listen"; };
  $("#hear", main).onclick = async () => {
    if (sample) return hush();
    const voice = val("voice"), a = sample = Object.assign(new Audio(`/voices/${voice}.mp3`), { voice });
    a.onended = () => { if (sample === a) hush(); };
    $("#hear", main).textContent = "Stop";
    try { await a.play(); } catch { if (sample === a) { hush(); toast("The sample couldn't be played. Try again."); } }
  };
  const words = () => val("script").split(/\s+/).filter(Boolean).length;
  const need = () => st.mode === "speaker" ? 15 + st.minutes * 8 : st.mode === "script" ? 8 + words() / 14 : 60; // minutes to make it
  const voices = () => (info.voices[val("lang")] || []).filter((v) => v.sex === one("sex"));
  function update() {
    st.mode = one("mode");
    const list = voices(), pick = $("#voice", main), offer = list.map((v) => v.id).join();
    if (pick.dataset.offer !== offer) { pick.dataset.offer = offer; pick.innerHTML = list.map((v) => `<option value="${esc(v.id)}">${esc(v.name)} (${esc(v.from)})</option>`).join(""); }
    if (sample && (st.mode === "speaker" || sample.voice !== pick.value)) hush();
    $$("[data-for]", form).forEach((x) => { x.hidden = !x.dataset.for.split(" ").includes(st.mode); });
    const slug = plain(val("name")), taken = info.names.includes(`${val("lang")}/${slug}`), h = $("#nameh", main), key = one("channel");
    h.textContent = taken ? "You already have a video with this name. Choose another." : "This is the title on YouTube, exactly as you type it. You can change it there later.";
    h.classList.toggle("bad", taken);
    $("#scripth", main).textContent = words() ? `${words().toLocaleString()} words, about ${length(words() / 140)} of video.` : "";
    const later = $("#later", main).checked, w = $("#when", main), t = new Date(w.value), wh = $("#whenh", main);
    w.disabled = later;
    const soon = !later && w.value && t < Date.now() + (need() + 60) * 60000;
    wh.textContent = later ? "It waits in YouTube Studio until you publish it." : soon ? (t < Date.now() ? "That time has passed." : `Too soon: making it takes about ${length(need())}, and you should watch it first.`) : "It uploads as private now and goes public at this time.";
    wh.classList.toggle("bad", !!soon);
    // the stage
    S.style.setProperty("--c", color(key)); S.style.setProperty("--accent", $("#accent", main).value);
    const talk = st.mode === "speaker";
    S.classList.toggle("told", !talk); S.classList.toggle("right", talk && one("side") === "right");
    $(".person", S).hidden = !talk || !st.cutout; $(".ghost", S).toggleAttribute("hidden", !talk || !!st.cutout); $(".dim", S).hidden = !talk;
    $(".wave", S).hidden = !talk; $(".name", S).textContent = talk ? val("speaker") : ""; $(".mark", S).textContent = talk ? val("watermark") : "";
    const yt = st.mode === "link" && /(?:v=|youtu\.be\/|shorts\/|live\/)([\w-]{11})/.exec(val("link"));
    $(".set", S).style.backgroundImage = yt ? `url(https://i.ytimg.com/vi/${yt[1]}/hqdefault.jpg)` : "";
    const first = st.mode === "script" ? val("script").split(/\s+/).slice(0, 7).join(" ") : "";
    $(".cap", S).innerHTML = talk ? "Hoy empieza <em>tu nueva</em> vida" : esc(first || (yt ? "" : "Your captions appear here"));
    $("#play", main).hidden = !talk || !st.audio;
    $(".sum", main).innerHTML = [["Channel", channelName(key)], ["Length", talk ? (st.minutes ? length(st.minutes) : "Add the audio") : st.mode === "script" ? (words() ? length(words() / 140) : "Add the script") : "Depends on the link"],
      ...(talk ? [] : [["Voice", `${list.find((v) => v.id === pick.value)?.name || ""}, ${one("sex")}`]]),
      ["Ready in about", length(need())], ["Goes public", later ? "When you publish it" : w.value ? when(w.value) : "Choose a time"]].map(([a, b]) => `<div><dt>${a}</dt><dd>${esc(b)}</dd></div>`).join("");
  }
  form.addEventListener("input", update); form.addEventListener("submit", (e) => e.preventDefault());

  /* files */
  let ctx, player, raf, audioURL;
  const stopAudio = () => { player?.pause(); cancelAnimationFrame(raf); const p = $("#play", main); if (p) p.textContent = "Play"; $$(".wave i", S).forEach((b) => b.style.removeProperty("transform")); };
  leave = () => { stopAudio(); hush(); ctx?.close(); if (audioURL) URL.revokeObjectURL(audioURL); onbeforeunload = null; };
  function dropbox(id, take) {
    const box = $("#" + id, main), input = $("input", box), title = $("b", box), sub = $("span", box), was = [title.textContent, sub.textContent], bad = box.nextElementSibling;
    ["dragenter", "dragover"].forEach((n) => box.addEventListener(n, () => box.classList.add("over"))); ["dragleave", "drop"].forEach((n) => box.addEventListener(n, () => box.classList.remove("over")));
    input.addEventListener("change", async () => {
      const f = input.files[0]; if (!f) return;
      bad.hidden = true; title.textContent = f.name; sub.textContent = "Checking...";
      try { sub.textContent = await take(f); box.classList.add("full"); }
      catch (e) { box.classList.remove("full"); [title.textContent, sub.textContent] = was; bad.textContent = e.message; bad.hidden = false; st[id] = null; input.value = ""; }
      update();
    });
  }
  dropbox("audio", async (f) => {
    stopAudio(); st.audio = null; st.minutes = 0;
    if (f.size > 600 * 1024 * 1024) throw new Error("That file is larger than 600 MB. Save it as MP3 first.");
    if (audioURL) URL.revokeObjectURL(audioURL);
    audioURL = URL.createObjectURL(f); player = new Audio(audioURL); player.onended = stopAudio; ctx?.close(); ctx = null;
    const s = await new Promise((ok) => { player.onloadedmetadata = () => ok(player.duration); player.onerror = () => ok(NaN); setTimeout(() => ok(NaN), 15000); });
    if (!isFinite(s)) throw new Error("This browser can't read that audio. Save it as MP3 and try again.");
    if (s < 5) throw new Error("The audio must be at least 5 seconds long.");
    if (s > info.max_audio_minutes * 60) throw new Error(`The audio is ${length(s / 60)} long. The limit is ${info.max_audio_minutes} minutes.`);
    st.audio = f; st.minutes = s / 60;
    return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}, ${(f.size / 1048576).toFixed(1)} MB`;
  });
  dropbox("cutout", async (f) => {
    st.cutout = null;
    const img = await createImageBitmap(f).catch(() => { throw new Error("That image can't be read. Save it as a PNG and try again."); });
    const k = Math.min(1, 1600 / img.height, 2400 / img.width), cv = Object.assign(document.createElement("canvas"), { width: Math.max(1, Math.round(img.width * k)), height: Math.max(1, Math.round(img.height * k)) });
    const g = cv.getContext("2d"); g.imageSmoothingQuality = "high"; g.drawImage(img, 0, 0, cv.width, cv.height);
    const px = g.getImageData(0, 0, cv.width, cv.height).data; let clear = 0, x0 = cv.width, y0 = cv.height, x1 = -1, y1 = -1;
    for (let i = 3, p = 0; i < px.length; i += 4, p++) { if (px[i] < 32) clear++; if (px[i] > 24) { const x = p % cv.width, y = (p / cv.width) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } }
    if (clear / (px.length / 4) < .02) throw new Error("This photo still has its background. Remove it first, for example with remove.bg or Canva, and save it as PNG.");
    if (x1 < 0) throw new Error("This image is completely transparent.");
    const out = Object.assign(document.createElement("canvas"), { width: x1 - x0 + 1, height: y1 - y0 + 1 });
    out.getContext("2d").drawImage(cv, -x0, -y0);
    st.cutout = await new Promise((r) => out.toBlob(r, "image/png"));
    const p = $(".person", S); if (p.src) URL.revokeObjectURL(p.src); p.src = URL.createObjectURL(st.cutout);
    return `${out.width} × ${out.height}, background removed`;
  });
  $("#play", main).onclick = async () => {
    if (!player.paused) return stopAudio();
    if (!ctx) { ctx = new AudioContext(); ctx.tap = ctx.createAnalyser(); ctx.tap.fftSize = 2048; ctx.createMediaElementSource(player).connect(ctx.tap).connect(ctx.destination); }
    await ctx.resume(); await player.play(); $("#play", main).textContent = "Pause";
    const buf = new Float32Array(2048), bars = $$(".wave i", S);
    const tick = () => { ctx.tap.getFloatTimeDomainData(buf); bars.forEach((b, i) => { let m = 0; for (let j = 0; j < 51; j++) m = Math.max(m, Math.abs(buf[i * 51 + j])); b.style.transform = `scaleY(${Math.min(1, .06 + Math.sqrt(m) * .95)})`; }); raf = requestAnimationFrame(tick); };
    tick();
  };

  /* send */
  async function sendFiles() {
    const { upload } = await api("upload/start", { project: `${val("lang")}/${plain(val("name"))}` }), size = 3.5 * 1024 * 1024, jobs = [], n = {};
    for (const [kind, f] of [["cutout", st.cutout], ["audio", st.audio]]) { n[kind] = Math.ceil(f.size / size); for (let i = 0; i < n[kind]; i++) jobs.push({ name: `${kind}.${String(i).padStart(3, "0")}`, part: f.slice(i * size, (i + 1) * size) }); }
    const total = jobs.length; let done = 0; const p = $(".prog", main); p.hidden = false; p.style.setProperty("--full", p.clientWidth + "px");
    const worker = async () => { for (let j; (j = jobs.shift());) { for (let t = 1; ; t++) { try { await api(`upload?id=${upload}&name=${j.name}`, j.part, true); break; } catch (e) { if (t >= 4 || (!e.offline && e.status < 500)) { jobs.length = 0; throw e; } await new Promise((r) => setTimeout(r, 1500 * t)); } } $("i", p).style.width = `${++done / total * 100}%`; go.textContent = `Sending the files, ${Math.round(done / total * 100)}%`; } };
    await Promise.all([worker(), worker(), worker()]);
    return { id: upload, ...n };
  }
  const go = $("#go", main), err = $("#err", main);
  go.onclick = async () => {
    const fail = (t, id) => { err.textContent = t; err.hidden = false; if (id) $("#" + id, main).focus(); };
    err.hidden = true; const later = $("#later", main).checked;
    if (plain(val("name")).length < 2) return fail("Give the video a name.", "name");
    if (/[<>]/.test(val("name"))) return fail("YouTube doesn't allow < or > in a title.", "name");
    if (info.names.includes(`${val("lang")}/${plain(val("name"))}`)) return fail("You already have a video with this name. Choose another.", "name");
    if (st.mode === "speaker" && !st.audio) return fail("Add the audio of the talk."); if (st.mode === "speaker" && !st.cutout) return fail("Add the cutout of the speaker.");
    if (st.mode === "script" && words() < 8) return fail("Paste the script first.", "script"); if (st.mode === "link" && !val("link")) return fail("Paste the YouTube link first.", "link");
    if (!later && !(new Date(val("when")) > Date.now())) return fail("Choose a time that hasn't passed, or keep it private.", "when");
    const b = { name: val("name"), lang: val("lang"), mode: st.mode, channel: one("channel"), publish_at: later ? "" : new Date(val("when")).toISOString(), text: val(st.mode === "link" ? "link" : "script"), documentary: $("#documentary", main).checked, voice: st.mode === "speaker" ? "" : val("voice"),
      speaker: val("speaker"), watermark: val("watermark"), side: one("side"), accent: $("#accent", main).value };
    go.disabled = true; stopAudio(); hush(); onbeforeunload = () => true; go.textContent = "Sending...";
    try {
      if (st.mode === "speaker") b.upload = await sendFiles();
      go.textContent = "Starting...";
      const d = await api("videos", b);
      try { localStorage.setItem("channel", b.channel); } catch { /* private window */ }
      info.names.push(d.project); onbeforeunload = null;
      last = { stages: last?.stages || ["Getting ready", "Words and voice", "Matching clips", "Rendering", "Uploading"], videos: [{ project: d.project, channel: b.channel, status: "queued", started: new Date().toISOString(), publish_at: b.publish_at || null, url: info.repo ? `https://github.com/${info.repo}/actions` : "", speaker: null }, ...(last?.videos || [])] };
      toast(`Started. You can close this page; it's on its way to ${d.channel}.`); location.hash = "#/";
    } catch (e) { onbeforeunload = null; if (e.gone) return; fail(e.message); go.disabled = false; go.textContent = "Make the video"; $(".prog", main).hidden = true; $(".prog i", main).style.width = 0; }
  };
  update();
}

/* ------------------------------------------------------------- channels */
function row(c, plainRow) {

  const k = c.check, busy = k && k.status !== "completed", stale = k && c.connected && new Date(k.at) < new Date(c.connected);
  const [cls, text] = c.pending ? ["look", info.owner ? "<b>Wants your approval</b>" : "<b>Waiting for approval</b>"] : !c.connected ? ["bad", "<b>Not connected.</b> Videos can't upload here yet."] : busy ? ["busy", "<b>Testing the connection...</b>"] : k && !stale && k.conclusion !== "success" ? ["bad", `<b>The last test failed.</b> <a href="${esc(k.url)}" target="_blank" rel="noopener">See why</a>, or connect it again.`] : ["ok", `<b>Connected</b>${k && !stale ? `, tested ${esc(ago(k.at))}` : ""}`];
  return `<div class="row" style="--c:${color(c.key)}"><div class="badge" aria-hidden="true">${esc([...c.name][0] || "?")}</div><div><h3>${esc(c.name)}</h3>${c.by && info.owner && !plainRow ? `<p class="small muted">Managed by ${esc(c.by)}</p>` : ""}<p class="state ${cls}">${text}</p></div><div class="does">${c.id ? `<a class="btn soft slim" href="https://www.youtube.com/channel/${esc(c.id)}" target="_blank" rel="noopener">Open channel</a>` : ""}${c.pending && info.owner ? `<button class="btn slim" data-approve="${esc(c.key)}" data-name="${esc(c.name)}">Approve</button>` : ""}${c.by && info.owner ? `<button class="btn soft slim" data-decline="${esc(c.key)}" data-name="${esc(c.name)}">${c.pending ? "Decline" : "Remove"}</button>` : ""}${c.connected && !c.pending ? `<button class="btn soft slim" data-test="${esc(c.key)}"${busy ? " disabled" : ""}>Test</button>` : ""}${info.google && !(info.owner && c.by) ? `<a class="btn ${c.connected ? "soft " : ""}slim" href="/api/google/start">${c.connected ? "Connect again" : "Connect"}</a>` : ""}</div></div>`;
}
// Approve, decline or remove a teammate's channel; true when it was done.
async function decide(e) {
  const b = e.target.closest("[data-approve],[data-decline]"); if (!b) return false;
  const yes = !!b.dataset.approve, name = b.dataset.name;
  if (!yes && !confirm(`Remove ${name} from the studio? Its YouTube login is deleted here. Videos already on YouTube stay.`)) return false;
  b.disabled = true;
  try { await api(yes ? "team/approve" : "team/decline", { key: b.dataset.approve || b.dataset.decline }); toast(yes ? `${name} is approved.` : `${name} is removed.`); info = await api("info"); badge(); return true; }
  catch (x) { toast(x.message); b.disabled = false; return false; }
}
async function channelsPage(main, q) {
  main.innerHTML = `<div class="head"><div><h1>${info.owner ? "Channels" : "Your channels"}</h1><p>${info.owner ? "Every channel has its own colour across the studio." : "The studio's owner approves each new channel before videos can go there."}</p></div>${info.google ? `<a class="btn" href="/api/google/start">Connect a channel</a>` : ""}</div><div class="gap"><div id="said"></div><div class="rows"><p class="muted">Loading your channels...</p></div><div id="help"></div>${info.owner ? "" : `<p class="small muted phone">Signed in as ${esc(info.name)}. <button class="btn soft slim out">Sign out</button></p>`}</div>`;
  if (!info.owner) $(".out", main).onclick = signOut;
  if (q.get("connected")) { $("#said").innerHTML = `<p class="note good"><b>${esc(q.get("connected"))}</b> is connected. New videos can go there now.</p>`; info = await api("info").catch(() => info); }
  if (q.get("waiting")) { $("#said").innerHTML = `<p class="note"><b>${esc(q.get("waiting"))}</b> is connected and waiting for approval. Tell the studio's owner to approve it.</p>`; info = await api("info").catch(() => info); }
  if (q.get("error")) $("#said").innerHTML = `<p class="note bad">${esc(q.get("error"))}</p>`;
  if (q.size) history.replaceState(null, "", "#/channels");
  $("#help").innerHTML = info.google ? `<p class="small muted">Google asks which account and channel to use, so sign in with the account that owns the channel. If it says "Google hasn't verified this app", choose Advanced, then continue. ${info.owner ? `If Google shows redirect_uri_mismatch, add this address to your Google web client: <code>${esc(info.redirect)}</code>` : ""}</p>`
    : !info.owner ? `<p class="note">Connecting channels isn't set up yet. Tell the studio's owner.</p>`
    : `<div class="note"><b>Connecting channels isn't set up yet.</b> Create a Google web client with this address: <code>${esc(info.redirect)}</code> Then add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in Vercel and redeploy.</div>`;
  let shown = null; // approvals, new channels and test results show by themselves
  const w = watch(async (on) => {
    try {
      const d = await api("channels"); if (!on()) return;
      if (shown?.some((c) => c.pending && d.channels.some((x) => x.key === c.key && !x.pending)) && !info.owner) toast("Your channel is approved. You can make videos now.");
      if (d.channels.filter((c) => c.pending).length !== info.waiting || d.channels.length !== shown?.length) { info = await api("info"); if (!on()) return; badge(); }
      shown = d.channels;
      fill($(".rows", main), d.channels.map((c) => row(c)).join("") || `<p class="muted">No channel yet. Connect the first one.</p>`);
    } catch (e) { if (on() && !e.gone && !shown) $(".rows", main).innerHTML = `<p class="note bad">${esc(e.message)}</p>`; }
  }, () => shown?.some((c) => c.check && c.check.status !== "completed") ? 6000 : 15000), load = w.now;
  main.onclick = async (e) => {
    if (await decide(e)) return load();
    const b = e.target.closest("[data-test]"); if (!b) return;
    b.disabled = true;
    try { await api("channels/test", { key: b.dataset.test }); toast("Testing. The result shows here in about a minute."); w.later(4000); }
    catch (x) { toast(x.message); b.disabled = false; }
  };
  await load();
}

/* ------------------------------------------------------------- team */
async function teamPage(main) {
  let team = null, on = true;
  main.innerHTML = `<div class="head"><div><h1>Team</h1><p>Teammates use their own login and see only their own channels and videos.</p></div></div>
    <div class="gap"><form class="addmate"><div class="f"><label for="mate">Add a teammate</label><input type="text" id="mate" maxlength="40" autocomplete="off" placeholder="Name"></div><button class="btn">Add</button></form><div id="team"><p class="muted">Loading your team...</p></div></div>`;
  const w = watch(async (open) => {
    try {
      const [t, c, i] = await Promise.all([api("team"), api("channels"), api("info")]); if (!open()) return;
      const seen = new Set($$("[data-show]", main).filter((b) => b.textContent === "Hide").map((b) => b.dataset.show));
      team = t; info = i; badge();
      fill($("#team"), t.members.map((m) => {
        const own = c.channels.filter((x) => x.by === m.key);
        return `<section class="mate"><div class="matehead"><h2>${esc(m.name)}</h2><div class="does"><button class="btn soft slim" data-reset="${esc(m.key)}">New password</button><button class="btn soft slim" data-remove="${esc(m.key)}">Remove</button></div></div>
          <div class="login"><div><span class="small muted">Password</span><code data-pass="${esc(m.key)}">${seen.has(m.key) ? esc(m.password) : "••••••••••••"}</code></div><div class="does"><button class="btn soft slim" data-show="${esc(m.key)}">${seen.has(m.key) ? "Hide" : "Show"}</button><button class="btn slim" data-share="${esc(m.key)}">Share login</button></div></div>
          <div class="rows">${own.map((x) => row(x, true)).join("") || `<p class="muted">No channel yet. After ${esc(m.name)} connects one, it shows here for your approval.</p>`}</div></section>`;
      }).join("") || `<p class="muted">Nobody yet. Add a teammate to give them their own login.</p>`);
    } catch (e) { if (open() && !e.gone && !team) $("#team").innerHTML = `<p class="note bad">${esc(e.message)}</p>`; }
  }, () => 15000), load = w.now, gone = leave; leave = () => { on = false; gone(); };
  const send = async (b, path, body, done) => { b.disabled = true; try { await api(path, body); toast(done); await load(); } catch (x) { toast(x.message); } b.disabled = false; };
  $(".addmate").onsubmit = async (e) => { e.preventDefault(); const name = $("#mate").value.trim(); if (!name) return $("#mate").focus(); await send($(".addmate .btn"), "team/add", { name }, `${name} is added. Share the login with them.`); if (on) $("#mate").value = ""; };
  $("#team").onclick = async (e) => {
    if (await decide(e)) return load();
    const b = e.target.closest("button"); if (!b) return;
    const key = b.dataset.show || b.dataset.share || b.dataset.reset || b.dataset.remove, m = team.members.find((x) => x.key === key); if (!m) return;
    if (b.dataset.show) { const c = $(`[data-pass="${key}"]`), hidden = c.textContent !== m.password; c.textContent = hidden ? m.password : "••••••••••••"; b.textContent = hidden ? "Hide" : "Show"; }
    if (b.dataset.share) {
      const text = `Video Studio login for ${m.name}\n${team.site}\nPassword: ${m.password}`;
      try { if (navigator.share && matchMedia("(pointer: coarse)").matches) await navigator.share({ text }); else { await navigator.clipboard.writeText(text); toast("Copied. Send it to them in a private message."); } }
      catch (x) { if (x.name !== "AbortError") toast("Couldn't copy it. Use Show and copy it by hand."); }
    }
    if (b.dataset.reset && confirm(`Make a new password for ${m.name}? The old one stops working at once.`)) await send(b, "team/reset", { key }, "New password made. Share it again.");
    if (b.dataset.remove && confirm(`Remove ${m.name}? They are signed out at once. Their channels stay until you remove them on the Channels page.`)) await send(b, "team/remove", { key }, `${m.name} is removed.`);
  };
  await load();
}

start().catch((e) => { app.innerHTML = `<div class="boot"><p class="note bad">${esc(e.message)}</p></div>`; });
