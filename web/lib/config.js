// Settings come from Vercel's Environment Variables; none are in the code.
export class UserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export function config(env = process.env) {
  const v = (k) => (env[k] || "").trim();
  const repo = v("GITHUB_REPO") ||
    (v("VERCEL_GIT_REPO_OWNER") && v("VERCEL_GIT_REPO_SLUG") ? `${v("VERCEL_GIT_REPO_OWNER")}/${v("VERCEL_GIT_REPO_SLUG")}` : "");
  return {
    password: v("APP_PASSWORD"), token: v("GITHUB_TOKEN"), repo, branch: "main",
    googleId: v("GOOGLE_CLIENT_ID"), googleSecret: v("GOOGLE_CLIENT_SECRET"),
    timezone: v("YT_TIMEZONE") || "Asia/Karachi",
  };
}

// What still has to be set up, in words for the owner. Never includes values.
export function missing(c) {
  const out = [];
  if (c.password.length < 12) out.push({ name: "APP_PASSWORD", why: c.password ? "is shorter than 12 characters" : "is not set" });
  if (!c.token) out.push({ name: "GITHUB_TOKEN", why: "is not set" });
  if (!/^[\w.-]+\/[\w.-]+$/.test(c.repo)) out.push({ name: "GITHUB_REPO", why: "is not set (owner/name)" });
  return out;
}
