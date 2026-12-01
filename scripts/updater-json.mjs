// Writes the updater's latest.json for a release once every build has uploaded
// its installers and their .sig files. The four builds run at the same time, so
// letting each one add its platform to latest.json would race: two could read the
// same file and the last upload would drop the other's platform. One job after
// all of them builds the whole file instead. Run by the release workflow:
//   GITHUB_TOKEN=... GITHUB_REPOSITORY=owner/repo RELEASE_ID=123 node scripts/updater-json.mjs
import { fileURLToPath } from 'node:url';

/**
 * The update each platform installs: the platform key, the bundle the updater
 * asks for first (os-arch-bundle), and the file. The first file listed for a
 * platform is also its plain os-arch entry: on Windows that is the NSIS setup.
 */
export const UPDATES = [
  { platform: 'darwin-aarch64', bundle: 'app', match: /_aarch64\.app\.tar\.gz$/ },
  { platform: 'darwin-x86_64', bundle: 'app', match: /_x64\.app\.tar\.gz$/ },
  { platform: 'windows-x86_64', bundle: 'nsis', match: /_x64-setup\.exe$/ },
  { platform: 'windows-x86_64', bundle: 'msi', match: /_x64_[a-z]{2}-[A-Z]{2}\.msi$/ },
  { platform: 'windows-aarch64', bundle: 'nsis', match: /_arm64-setup\.exe$/ },
];

/** Every platform must have an update, or the release isn't published. */
export const PLATFORMS = ['darwin-aarch64', 'darwin-x86_64', 'windows-x86_64', 'windows-aarch64'];

/**
 * latest.json from the release's asset names and the text of its .sig files.
 * URLs name the tag, so they work once the draft is published (a draft's own
 * download URLs use a temporary tag). Throws when a platform has no signed update.
 */
export function buildLatest({ repo, tag, notes, pubDate, names, sigs }) {
  const platforms = {};
  for (const u of UPDATES) {
    const file = names.find((n) => u.match.test(n));
    if (!file) continue;
    const signature = sigs[`${file}.sig`];
    if (!signature || !signature.trim()) continue;
    const entry = { signature: signature.trim(), url: `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(file)}` };
    platforms[`${u.platform}-${u.bundle}`] = entry;
    platforms[u.platform] ??= entry;
  }
  const missing = PLATFORMS.filter((p) => !platforms[p]);
  if (missing.length) throw new Error(`No signed update for ${missing.join(', ')}`);
  return { version: tag.replace(/^v/, ''), notes: notes ?? '', pub_date: pubDate, platforms };
}

/** The .sig files buildLatest needs: one per update file found. */
export function sigNames(names) {
  return UPDATES.map((u) => names.find((n) => u.match.test(n))).filter((n) => n && names.includes(`${n}.sig`)).map((n) => `${n}.sig`);
}

async function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  const id = process.env.RELEASE_ID;
  const token = process.env.GITHUB_TOKEN;
  if (!repo || !id || !token) throw new Error('GITHUB_REPOSITORY, RELEASE_ID and GITHUB_TOKEN must be set');
  const headers = { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'User-Agent': 'sfdesk-release' };
  const api = async (path, init = {}) => {
    const res = await fetch(path.startsWith('https:') ? path : `https://api.github.com/repos/${repo}/${path}`, { ...init, headers: { ...headers, ...init.headers } });
    if (!res.ok) throw new Error(`GitHub API ${path}: ${res.status} ${await res.text()}`);
    return res;
  };
  const release = await (await api(`releases/${id}`)).json();
  const assets = [];
  for (let page = 1; ; page++) {
    const batch = await (await api(`releases/${id}/assets?per_page=100&page=${page}`)).json();
    assets.push(...batch);
    if (batch.length < 100) break;
  }
  const names = assets.map((a) => a.name);
  const sigs = {};
  for (const name of sigNames(names)) {
    const asset = assets.find((a) => a.name === name);
    sigs[name] = await (await api(`releases/assets/${asset.id}`, { headers: { Accept: 'application/octet-stream' } })).text();
  }
  const latest = buildLatest({ repo, tag: release.tag_name, notes: release.body, pubDate: new Date().toISOString(), names, sigs });
  for (const old of assets.filter((a) => a.name === 'latest.json')) await api(`releases/assets/${old.id}`, { method: 'DELETE' });
  await api(`https://uploads.github.com/repos/${repo}/releases/${id}/assets?name=latest.json`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(latest, null, 2),
  });
  console.log(`latest.json uploaded for ${release.tag_name}: ${Object.keys(latest.platforms).join(', ')}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
