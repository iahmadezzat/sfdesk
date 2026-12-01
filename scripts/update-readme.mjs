// Rewrites the README's Download and What's new sections from the latest
// GitHub release. Run by the release workflow after the installers are uploaded:
//   GITHUB_TOKEN=... GITHUB_REPOSITORY=owner/repo node scripts/update-readme.mjs
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const ASSETS = [
  { label: 'macOS, Apple silicon', match: /_aarch64\.dmg$/ },
  { label: 'macOS, Intel', match: /_x64\.dmg$/ },
  { label: 'Windows, x64', match: /_x64-setup\.exe$/ },
  { label: 'Windows, x64 (MSI)', match: /_x64_[a-z]{2}-[A-Z]{2}\.msi$/ },
  { label: 'Windows, ARM', match: /_arm64-setup\.exe$/ },
];

/** Replaces the text between <!-- name:start --> and <!-- name:end -->. */
export function replaceSection(text, name, body) {
  const re = new RegExp(`(<!-- ${name}:start -->)[\\s\\S]*?(<!-- ${name}:end -->)`);
  if (!re.test(text)) throw new Error(`README has no ${name} section`);
  // A function, so a "$&" or "$1" in the release notes is kept as written.
  return text.replace(re, (_, start, end) => `${start}\n${body.trim()}\n${end}`);
}

export function downloadSection(release) {
  const rows = [];
  for (const a of ASSETS) {
    const asset = release.assets.find((x) => a.match.test(x.name));
    if (asset) rows.push(`| ${a.label} | [${asset.name}](${asset.browser_download_url}) |`);
  }
  const date = release.published_at ? release.published_at.slice(0, 10) : '';
  const head = `**[sfDesk ${release.tag_name}](${release.html_url})**${date ? `, released ${date}` : ''}`;
  if (!rows.length) return `${head}\n\nThe installers are still being built. Check the [release page](${release.html_url}).`;
  return [head, '', '| Your computer | Download |', '| --- | --- |', ...rows, '', 'Not sure which Mac you have? Apple menu → About This Mac: "Apple M…" means Apple silicon.'].join('\n');
}

/** Release notes without the version heading that release-please adds. */
export function whatsNewSection(release) {
  const body = (release.body ?? '').replace(/\r\n/g, '\n').trim();
  const lines = body.split('\n').filter((l, i) => !(i === 0 && /^#{1,3}\s*\[?v?\d+\.\d+\.\d+/.test(l)));
  const text = lines.join('\n').trim() || 'Small fixes and improvements.';
  return `**${release.tag_name}**\n\n${text.replace(/^### /gm, '#### ')}`;
}

async function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) throw new Error('GITHUB_REPOSITORY is not set');
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'sfdesk-readme' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers });
  if (res.status === 404) {
    console.log('No release yet; README unchanged.');
    return;
  }
  if (!res.ok) throw new Error(`GitHub API: ${res.status} ${await res.text()}`);
  const release = await res.json();
  const path = fileURLToPath(new URL('../README.md', import.meta.url));
  const before = await readFile(path, 'utf8');
  let after = replaceSection(before, 'download', downloadSection(release));
  after = replaceSection(after, 'whats-new', whatsNewSection(release));
  if (after === before) {
    console.log('README already up to date.');
    return;
  }
  await writeFile(path, after);
  console.log(`README updated for ${release.tag_name}.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
