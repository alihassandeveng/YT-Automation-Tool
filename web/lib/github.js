import { blake2b } from "blakejs";
import nacl from "tweetnacl";
import { UserError } from "./config.js";

const API = "https://api.github.com";

// Answers GitHub already gave, by address. Asking "has it changed?" is free, so
// the dashboard can look every few seconds without using up the hourly limit.
const seen = new Map();

export function github(c, fetchFn = fetch) {
  const headers = { Authorization: `Bearer ${c.token}`, Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "video-studio" };

  async function call(method, path, body, { ok404 = false, live = false } = {}) {
    const url = path.startsWith("https://") ? path : `${API}/repos/${c.repo}${path}`;
    const old = live ? seen.get(url) : null;
    const r = await fetchFn(url, { method, headers: { ...headers, ...(old ? { "If-None-Match": old.tag } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined });
    if (r.status === 304 && old) return JSON.parse(old.text);
    if (r.status === 404 && ok404) return null;
    if (!r.ok) {
      const detail = (await r.json().catch(() => ({}))).message || "";
      const e = new UserError(explain(r.status, detail, method, path), 502);
      e.github = r.status;
      throw e;
    }
    const tag = live && r.headers.get("etag");
    if (tag) {
      const text = await r.text();
      seen.delete(url); seen.set(url, { tag, text });
      if (seen.size > 200) seen.delete(seen.keys().next().value);
      return JSON.parse(text);
    }
    return r.status === 204 ? {} : r.json().catch(() => ({}));
  }

  function explain(status, detail, method, path) {
    if (status === 401) return "GitHub refused the access token. It may have expired: make a new one and update GITHUB_TOKEN in Vercel.";
    if (status === 403 && /rate limit/i.test(detail)) return "GitHub's hourly limit is used up. Try again in a few minutes.";
    if (status === 403 || (status === 404 && method !== "GET")) {
      const need = path.includes("/secrets") ? "Secrets" : path.includes("/actions/") ? "Actions" : "Contents";
      return `The GitHub token isn't allowed to do this. Give it "${need}: Read and write" for ${c.repo}.`;
    }
    if (status === 404) return `GitHub can't find ${c.repo} with this token.`;
    return `GitHub answered ${status}: ${detail || "no details"}`;
  }

  // Text of several files on main in one request; null for a missing file.
  async function files(paths) {
    if (!paths.length) return {};
    const [owner, name] = c.repo.split("/");
    const parts = paths.map((p, i) => `f${i}: object(expression: ${JSON.stringify(`${c.branch}:${p}`)}) { ... on Blob { text } }`);
    const d = await call("POST", `${API}/graphql`, { query: `query($o:String!,$n:String!){repository(owner:$o,name:$n){${parts.join(" ")}}}`,
      variables: { o: owner, n: name } });
    if (!d.data?.repository) throw new UserError(`GitHub can't read ${c.repo}: ${d.errors?.[0]?.message || "unknown reason"}`, 502);
    return Object.fromEntries(paths.map((p, i) => [p, d.data.repository[`f${i}`]?.text ?? null]));
  }

  async function projectNames(langs) {
    const [owner, name] = c.repo.split("/");
    const parts = langs.map((l) => `${l}: object(expression: "${c.branch}:projects/${l}") { ... on Tree { entries { name type } } }`);
    const d = await call("POST", `${API}/graphql`, { query: `query($o:String!,$n:String!){repository(owner:$o,name:$n){${parts.join(" ")}}}`,
      variables: { o: owner, n: name } });
    const repo = d.data?.repository;
    if (!repo) throw new UserError(`GitHub can't read ${c.repo}: ${d.errors?.[0]?.message || "unknown reason"}`, 502);
    return langs.flatMap((l) => (repo[l]?.entries || []).filter((e) => e.type === "tree").map((e) => `${l}/${e.name}`));
  }

  // One commit on main. `make` gets the current commit id and returns
  // {path: text}, so a retry after a clash works from the newest state.
  async function commit(message, make) {
    for (let attempt = 1; ; attempt++) {
      const head = (await call("GET", `/git/ref/heads/${c.branch}`)).object.sha;
      const changes = await make(head);
      const base = (await call("GET", `/git/commits/${head}`)).tree.sha;
      const entries = Object.entries(changes);
      const tree = entries.length ? (await call("POST", "/git/trees", { base_tree: base,
        tree: entries.map(([path, content]) => ({ path, mode: "100644", type: "blob", content })) })).sha : base;
      const made = await call("POST", "/git/commits", { message, tree, parents: [head] });
      try {
        await call("PATCH", `/git/refs/heads/${c.branch}`, { sha: made.sha });
        return made.sha;
      } catch (e) {
        if (![409, 422].includes(e.github) || attempt >= 5) throw e; // somebody else pushed meanwhile
        await new Promise((r) => setTimeout(r, 400 * attempt));
      }
    }
  }

  async function putAsset(releaseId, name, bytes) {
    const url = `https://uploads.github.com/repos/${c.repo}/releases/${releaseId}/assets?name=${encodeURIComponent(name)}`;
    for (let attempt = 1; ; attempt++) {
      const r = await fetchFn(url, { method: "POST", headers: { ...headers, "Content-Type": "application/octet-stream" }, body: bytes });
      if (r.ok) return;
      if (r.status === 422 && attempt === 1) { // this piece was sent before: replace it
        for (let page = 1; page <= 10; page++) {
          const list = await call("GET", `/releases/${releaseId}/assets?per_page=100&page=${page}`);
          const old = list.find((a) => a.name === name);
          if (old) { await call("DELETE", `/releases/assets/${old.id}`, null, { ok404: true }); break; }
          if (list.length < 100) break;
        }
        continue;
      }
      throw new UserError(explain(r.status, "", "POST", "/releases"), 502);
    }
  }

  async function putSecret(name, value) {
    const pk = await call("GET", "/actions/secrets/public-key");
    await call("PUT", `/actions/secrets/${name}`, { encrypted_value: sealedBox(value, pk.key), key_id: pk.key_id });
  }

  return { call, files, projectNames, commit, putAsset, putSecret };
}

// libsodium's crypto_box_seal, the form GitHub wants secrets in.
export function sealedBox(text, publicKeyBase64) {
  const to = new Uint8Array(Buffer.from(publicKeyBase64, "base64"));
  const pair = nacl.box.keyPair();
  const nonce = blake2b(Buffer.concat([pair.publicKey, to]), undefined, 24);
  const box = nacl.box(new Uint8Array(Buffer.from(text, "utf8")), nonce, to, pair.secretKey);
  return Buffer.concat([pair.publicKey, box]).toString("base64");
}
