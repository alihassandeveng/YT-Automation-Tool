# Video Studio: the web dashboard

A private website for this project. It sends your recording, script or link to
this repo, where GitHub Actions makes the video and uploads it to YouTube.
Nothing needs to stay open. The Codespace dashboard keeps working as before.

## Set it up once

Type every key straight into Vercel. Never put one in a chat, a file or this repo.

### 1. Create the GitHub token
1. Open https://github.com/settings/personal-access-tokens/new
2. Name `Video Studio`, choose an expiration, and note the date: the site stops when it expires.
3. Repository access: **Only select repositories**, then this repo.
4. Repository permissions, each **Read and write**: **Contents**, **Actions**, **Secrets**.
5. **Generate token**, and keep the page open for step 2.

### 2. Put the site on Vercel
1. Open https://vercel.com/new, sign in with GitHub and import this repo.
2. **Root Directory**: choose `web`. Leave the build settings alone.
3. Under **Environment Variables** add:

| Name | Value |
| --- | --- |
| `APP_PASSWORD` | A password you invent for the site, 12 characters or more |
| `GITHUB_TOKEN` | The token from step 1 |

4. **Deploy**, then open the site and sign in. You can already make videos for the
   channels that are connected.

### 3. Let the site connect new channels
1. In the Google Cloud project you already use for YouTube uploads, open
   https://console.cloud.google.com/auth/clients
2. **Create client**, type **Web application**, name `Video Studio`.
3. **Authorized redirect URIs**: the address shown on the site's Channels page,
   `https://<your-site>.vercel.app/api/google/callback`
4. Copy the client ID and secret into Vercel (Settings, Environment Variables) as
   `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
5. Deployments, the newest one, **Redeploy**.

Channels that are already connected stay connected.

### Optional settings
| Name | When |
| --- | --- |
| `YT_TIMEZONE` | Only if you changed the `YT_TIMEZONE` variable on GitHub; both must match. Default `Asia/Karachi` |
| `GITHUB_REPO` | `owner/name`, only if the site can't find the repo by itself |

## Teammates
Give someone their own login on the **Team** page. They need step 3 above, so they can
connect their channels.

1. **Team**, open the teammate, **Share login**, and send it in a private message.
2. They sign in on their phone, open **Channels** and connect their channel.
3. You press **Approve** on the Team page. Only then can videos go to that channel.

They see only their own channels and videos. They can't use, test, stop or change
yours, and can't open the Team page; the server checks this on every request.
**New password** and **Remove** sign them out at once. Changing `APP_PASSWORD` or
`GITHUB_TOKEN` also changes every teammate's password, so share the logins again.
All videos share this project's Gemini, stock-clip and YouTube daily limits.

## Live progress
Pages update by themselves, every few seconds while they are on screen. The numbers
("scene 12 of 40") come from a commit status called `studio` that the workflow writes
(`tools/progress.py`). Without it the page still shows which of the five steps runs.

## Good to know
- The repo is public: recordings, cutouts and scripts can be seen on GitHub.
- Vercel's free plan is for personal, non-commercial use. A paid service needs Pro.
- Whoever has the password can upload to your channels. To sign everyone out, change
  `APP_PASSWORD` and redeploy.

## On your computer
```
cd web
npm install
npm test                    # pretend GitHub and Google, no internet needed
node test/dev.js --fake     # http://localhost:3210, password: correct horse battery
```
