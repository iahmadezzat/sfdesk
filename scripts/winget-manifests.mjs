// Writes the winget manifests (winget install AhmadEzzat.sfDesk) for a release:
// the version, installer and en-US locale files that microsoft/winget-pkgs keeps
// under manifests/a/AhmadEzzat/sfDesk/<version>/. The Winget workflow runs it
// after a release is published and sends the files to winget-pkgs with Komac:
//   GITHUB_TOKEN=... GITHUB_REPOSITORY=owner/repo [RELEASE_ID=123] node scripts/winget-manifests.mjs <folder>
// Without RELEASE_ID it uses the latest published release.
// The whole files come from the functions below, so change the listing here.
import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { digestOf } from './homebrew-cask.mjs';

export const PACKAGE_ID = 'AhmadEzzat.sfDesk';
export const MANIFEST_VERSION = '1.10.0';

/**
 * The installers winget offers, one per Windows architecture. Only the NSIS
 * setups: they install for the current user, as the download links do, and the
 * app's own updates use them too. The MSI stays a download for managed installs.
 */
export const INSTALLERS = [
  { architecture: 'x64', file: (v) => `sfDesk_${v}_x64-setup.exe` },
  { architecture: 'arm64', file: (v) => `sfDesk_${v}_arm64-setup.exe` },
];

const conf = JSON.parse(await readFile(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));

/** What the listing says about sfDesk. Names and text come from tauri.conf.json, like the installers'. */
export const META = {
  name: conf.productName,
  publisher: conf.bundle.publisher,
  license: conf.bundle.license,
  copyright: conf.bundle.copyright,
  shortDescription: conf.bundle.shortDescription,
  description: conf.bundle.longDescription,
  publisherUrl: 'https://ahmadezzat.me',
  packageUrl: 'https://iahmadezzat.github.io/sfdesk/',
  moniker: 'sfdesk',
  tags: ['salesforce', 'salesforce-cli', 'sfdx', 'soql', 'apex', 'developer-tools', 'gui'],
};

/** The folder winget-pkgs keeps a version's manifests in. */
export function manifestDir(version) {
  const [publisher, name] = PACKAGE_ID.split('.');
  return `manifests/${publisher[0].toLowerCase()}/${publisher}/${name}/${version}`;
}

/** A YAML scalar: plain when it can't be misread, otherwise a double-quoted (JSON) string. */
function scalar(value) {
  const s = String(value);
  return /^[A-Za-z][\w .,/()+-]*$/.test(s) && !/[:#]/.test(s) && !/^(true|false|yes|no|on|off|null)$/i.test(s) ? s : JSON.stringify(s);
}

const header = (type) => `# Written by sfDesk's Winget workflow from scripts/winget-manifests.mjs.
# yaml-language-server: $schema=https://aka.ms/winget-manifest.${type}.${MANIFEST_VERSION}.schema.json
`;

function check({ repo, version, date, sha256 }) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? '')) throw new Error(`Unexpected repository: ${repo}`);
  if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw new Error(`Unexpected version: ${version}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '')) throw new Error(`Unexpected release date: ${date}`);
  for (const { architecture } of INSTALLERS) {
    if (!/^[0-9a-f]{64}$/i.test(sha256?.[architecture] ?? '')) throw new Error(`No SHA-256 for the ${architecture} installer`);
  }
}

/**
 * The three manifest files for a release, by file name. Throws on a value that
 * doesn't look right, so nothing odd lands in a pull request to winget-pkgs.
 */
export function manifests({ repo, version, date, sha256 }) {
  check({ repo, version, date, sha256 });
  const id = `PackageIdentifier: ${PACKAGE_ID}\nPackageVersion: ${version}\n`;
  const download = `https://github.com/${repo}/releases/download/v${version}`;
  const versionFile = `${header('version')}
${id}DefaultLocale: en-US
ManifestType: version
ManifestVersion: ${MANIFEST_VERSION}
`;
  const installerFile = `${header('installer')}
${id}InstallerLocale: en-US
InstallerType: nullsoft
Scope: user
InstallModes:
- interactive
- silent
- silentWithProgress
UpgradeBehavior: install
ProductCode: ${scalar(META.name)}
ReleaseDate: ${date}
AppsAndFeaturesEntries:
- DisplayName: ${scalar(META.name)}
  Publisher: ${scalar(META.publisher)}
  ProductCode: ${scalar(META.name)}
InstallationMetadata:
  DefaultInstallLocation: ${JSON.stringify(`%LocalAppData%\\${META.name}`)}
Installers:
${INSTALLERS.map(
  (i) => `- Architecture: ${i.architecture}
  InstallerUrl: ${download}/${i.file(version)}
  InstallerSha256: ${sha256[i.architecture].toUpperCase()}`,
).join('\n')}
ManifestType: installer
ManifestVersion: ${MANIFEST_VERSION}
`;
  const localeFile = `${header('defaultLocale')}
${id}PackageLocale: en-US
Publisher: ${scalar(META.publisher)}
PublisherUrl: ${META.publisherUrl}
PublisherSupportUrl: https://github.com/${repo}/issues
Author: ${scalar(META.publisher)}
PackageName: ${scalar(META.name)}
PackageUrl: ${META.packageUrl}
License: ${scalar(META.license)}
LicenseUrl: https://github.com/${repo}/blob/main/LICENSE
Copyright: ${scalar(META.copyright)}
ShortDescription: ${scalar(META.shortDescription)}
Description: ${scalar(META.description)}
Moniker: ${META.moniker}
Tags:
${META.tags.map((t) => `- ${t}`).join('\n')}
ReleaseNotesUrl: https://github.com/${repo}/releases/tag/v${version}
ManifestType: defaultLocale
ManifestVersion: ${MANIFEST_VERSION}
`;
  return {
    [`${PACKAGE_ID}.yaml`]: versionFile,
    [`${PACKAGE_ID}.installer.yaml`]: installerFile,
    [`${PACKAGE_ID}.locale.en-US.yaml`]: localeFile,
  };
}

/** The setup for each architecture, by the name the installer manifest links to. Throws when one is missing. */
export function setupAssets(version, assets) {
  const found = {};
  for (const i of INSTALLERS) {
    const name = i.file(version);
    const asset = assets.find((a) => a.name === name);
    if (!asset) throw new Error(`The release has no ${name}`);
    found[i.architecture] = asset;
  }
  return found;
}

async function main() {
  const out = process.argv[2];
  const repo = process.env.GITHUB_REPOSITORY;
  const id = process.env.RELEASE_ID;
  if (!out || !repo) throw new Error('Usage: GITHUB_REPOSITORY=owner/repo [RELEASE_ID=123] node scripts/winget-manifests.mjs <folder>');
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'sfdesk-release' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const api = async (path, extra = {}) => {
    const res = await fetch(`https://api.github.com/repos/${repo}/${path}`, { headers: { ...headers, ...extra } });
    if (!res.ok) throw new Error(`GitHub API ${path}: ${res.status} ${await res.text()}`);
    return res;
  };
  const release = await (await api(id ? `releases/${id}` : 'releases/latest')).json();
  if (release.draft) throw new Error(`${release.tag_name} is still a draft; winget must point at a published release`);
  const version = release.tag_name.replace(/^v/, '');
  const sha256 = {};
  for (const [arch, asset] of Object.entries(setupAssets(version, release.assets))) {
    // GitHub records a digest for every upload; download and hash only if it's missing.
    sha256[arch] = digestOf(asset);
    if (!sha256[arch]) {
      const bytes = await (await api(`releases/assets/${asset.id}`, { Accept: 'application/octet-stream' })).arrayBuffer();
      sha256[arch] = createHash('sha256').update(Buffer.from(bytes)).digest('hex');
    }
  }
  const dir = join(out, manifestDir(version));
  await mkdir(dir, { recursive: true });
  for (const [name, text] of Object.entries(manifests({ repo, version, date: release.published_at.slice(0, 10), sha256 }))) {
    await writeFile(join(dir, name), text);
  }
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `version=${version}\ndir=${dir}\n`);
  console.log(`winget manifests written for ${release.tag_name}: ${dir}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
