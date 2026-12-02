// Writes the Homebrew cask (brew install --cask iahmadezzat/tap/sfdesk) for a
// release. The release workflow runs it once the release is published, inside a
// checkout of the tap repository, and pushes the result:
//   GITHUB_TOKEN=... GITHUB_REPOSITORY=owner/repo RELEASE_ID=123 node scripts/homebrew-cask.mjs tap/Casks/sfdesk.rb
// Without RELEASE_ID it uses the latest published release.
// The whole file comes from caskFile below, so change the cask here, not in the tap.
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The disk image for each Mac. The names must match the cask's url line. */
export const DMGS = { arm: 'aarch64', intel: 'x64' };

/** Files and folders sfDesk leaves in the user's Library, for `brew uninstall --zap`. */
const ZAP = [
  '~/Library/Application Support/io.github.iahmadezzat.sfdesk',
  '~/Library/Caches/io.github.iahmadezzat.sfdesk',
  '~/Library/HTTPStorages/io.github.iahmadezzat.sfdesk',
  '~/Library/Preferences/io.github.iahmadezzat.sfdesk.plist',
  '~/Library/Saved Application State/io.github.iahmadezzat.sfdesk.savedState',
  '~/Library/WebKit/io.github.iahmadezzat.sfdesk',
];

/** The cask's text. Throws on a value that doesn't look right, so nothing odd lands in Ruby. */
export function caskFile({ repo, version, sha256 }) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? '')) throw new Error(`Unexpected repository: ${repo}`);
  if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw new Error(`Unexpected version: ${version}`);
  for (const mac of Object.keys(DMGS)) {
    if (!/^[0-9a-f]{64}$/.test(sha256?.[mac] ?? '')) throw new Error(`No SHA-256 for the ${mac} disk image`);
  }
  return `# Written by sfDesk's release workflow for every release, from
# scripts/homebrew-cask.mjs in https://github.com/${repo}.
# Change the cask there: edits made here are replaced by the next release.
cask "sfdesk" do
  arch arm: "${DMGS.arm}", intel: "${DMGS.intel}"

  version "${version}"
  sha256 arm:   "${sha256.arm}",
         intel: "${sha256.intel}"

  url "https://github.com/${repo}/releases/download/v#{version}/sfDesk_#{version}_#{arch}.dmg"
  name "sfDesk"
  desc "Desktop app for the Salesforce CLI"
  homepage "https://github.com/${repo}"

  livecheck do
    url :url
    strategy :github_latest
  end

  auto_updates true
  depends_on macos: ">= :monterey"

  app "sfDesk.app"

  zap trash: [
${ZAP.map((p) => `    "${p}",`).join('\n')}
  ]
end
`;
}

/** The disk image asset for each Mac, as the cask's url line names them. Throws when one is missing. */
export function dmgAssets(version, assets) {
  const found = {};
  for (const [mac, arch] of Object.entries(DMGS)) {
    const name = `sfDesk_${version}_${arch}.dmg`;
    const asset = assets.find((a) => a.name === name);
    if (!asset) throw new Error(`The release has no ${name}`);
    found[mac] = asset;
  }
  return found;
}

/** The SHA-256 GitHub records for an asset ("sha256:<hex>"), if it has one. */
export function digestOf(asset) {
  const m = /^sha256:([0-9a-f]{64})$/.exec(asset.digest ?? '');
  return m ? m[1] : null;
}

async function main() {
  const out = process.argv[2];
  const repo = process.env.GITHUB_REPOSITORY;
  const id = process.env.RELEASE_ID;
  if (!out || !repo) throw new Error('Usage: GITHUB_REPOSITORY=owner/repo [RELEASE_ID=123] node scripts/homebrew-cask.mjs <cask.rb>');
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'sfdesk-release' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const api = async (path, extra = {}) => {
    const res = await fetch(`https://api.github.com/repos/${repo}/${path}`, { headers: { ...headers, ...extra } });
    if (!res.ok) throw new Error(`GitHub API ${path}: ${res.status} ${await res.text()}`);
    return res;
  };
  const release = await (await api(id ? `releases/${id}` : 'releases/latest')).json();
  if (release.draft) throw new Error(`${release.tag_name} is still a draft; the cask must point at a published release`);
  const version = release.tag_name.replace(/^v/, '');
  const assets = dmgAssets(version, release.assets);
  const sha256 = {};
  for (const [mac, asset] of Object.entries(assets)) {
    // GitHub records a digest for every upload; download and hash only if it's missing.
    sha256[mac] = digestOf(asset);
    if (!sha256[mac]) {
      const bytes = await (await api(`releases/assets/${asset.id}`, { Accept: 'application/octet-stream' })).arrayBuffer();
      sha256[mac] = createHash('sha256').update(Buffer.from(bytes)).digest('hex');
    }
  }
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, caskFile({ repo, version, sha256 }));
  console.log(`Cask written for ${release.tag_name}: ${out}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
