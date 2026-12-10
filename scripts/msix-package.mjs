// Lays out one architecture of the Microsoft Store package (MSIX): the app,
// its logos and Package.appxmanifest, in a folder that `winapp pack` turns into
// a package. The Microsoft Store workflow runs it for x64 and for arm64, then
// packs both folders into one .msixbundle for Partner Center:
//   node scripts/msix-package.mjs <sfdesk.exe> <x64|arm64> <version> <folder>
// The Store signs packages itself, so the bundle goes up unsigned.
// The identity values come from Partner Center (sfDesk → Product identity).
import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const IDENTITY = {
  name: 'AhmadEzzat.sfDesk',
  publisher: 'CN=A7984799-E754-4545-B961-50362F93A729',
  publisherDisplayName: 'Ahmad Ezzat',
};
export const STORE_ID = '9NH1W0H6HVBZ';
export const ARCHES = ['x64', 'arm64'];

/**
 * Write virtualization off (desktop6) needs Windows 10 2004. Off, because the
 * Salesforce CLI that sfDesk runs keeps its data, plugins and updates under
 * %LOCALAPPDATA%\sf and npm's global folder: redirected into the package, they
 * would split from the CLI the terminal uses.
 */
export const MIN_WINDOWS = '10.0.19041.0';
export const MAX_TESTED = '10.0.26100.0';

/** Logos from src-tauri/icons, the ones Tauri makes for every build. */
const ICONS = ['StoreLogo.png', 'Square44x44Logo.png', 'Square71x71Logo.png', 'Square150x150Logo.png'];

const conf = JSON.parse(await readFile(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));

/**
 * The package version for an sfDesk version: four parts, each at most 65535.
 * The Store keeps the fourth part for itself (0), and the first can't be 0.
 */
export function msixVersion(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!m) throw new Error(`${version} isn't a plain x.y.z version`);
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 65535)) throw new Error(`${version} has a part over 65535`);
  if (parts[0] === 0) throw new Error(`The Microsoft Store doesn't take versions starting with 0, like ${version}`);
  return `${parts.join('.')}.0`;
}

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Package.appxmanifest for one architecture. */
export function manifest({ version, arch }) {
  if (!ARCHES.includes(arch)) throw new Error(`Unknown architecture ${arch}`);
  return `<?xml version="1.0" encoding="utf-8"?>
<!-- Written by scripts/msix-package.mjs. Change it there. -->
<Package
  xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
  xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
  xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
  xmlns:desktop6="http://schemas.microsoft.com/appx/manifest/desktop/windows10/6"
  IgnorableNamespaces="uap rescap desktop6">
  <Identity Name="${IDENTITY.name}" Publisher="${IDENTITY.publisher}" Version="${msixVersion(version)}" ProcessorArchitecture="${arch}" />
  <Properties>
    <DisplayName>${esc(conf.productName)}</DisplayName>
    <PublisherDisplayName>${esc(IDENTITY.publisherDisplayName)}</PublisherDisplayName>
    <Logo>Assets\\StoreLogo.png</Logo>
    <desktop6:FileSystemWriteVirtualization>disabled</desktop6:FileSystemWriteVirtualization>
    <desktop6:RegistryWriteVirtualization>disabled</desktop6:RegistryWriteVirtualization>
  </Properties>
  <Dependencies>
    <TargetDeviceFamily Name="Windows.Desktop" MinVersion="${MIN_WINDOWS}" MaxVersionTested="${MAX_TESTED}" />
  </Dependencies>
  <Resources>
    <Resource Language="en-us" />
  </Resources>
  <Applications>
    <Application Id="sfDesk" Executable="sfDesk.exe" EntryPoint="Windows.FullTrustApplication">
      <uap:VisualElements
        DisplayName="${esc(conf.productName)}"
        Description="${esc(conf.bundle.shortDescription)}"
        BackgroundColor="transparent"
        Square150x150Logo="Assets\\Square150x150Logo.png"
        Square44x44Logo="Assets\\Square44x44Logo.png">
        <uap:DefaultTile Square71x71Logo="Assets\\Square71x71Logo.png" />
      </uap:VisualElements>
    </Application>
  </Applications>
  <Capabilities>
    <rescap:Capability Name="runFullTrust" />
    <rescap:Capability Name="unvirtualizedResources" />
  </Capabilities>
</Package>
`;
}

async function main() {
  const [exe, arch, version, folder] = process.argv.slice(2);
  if (!folder) throw new Error('Usage: node scripts/msix-package.mjs <sfdesk.exe> <x64|arm64> <version> <folder>');
  const text = manifest({ version, arch });
  const assets = join(folder, 'Assets');
  await mkdir(assets, { recursive: true });
  await copyFile(exe, join(folder, 'sfDesk.exe'));
  const icons = fileURLToPath(new URL('../src-tauri/icons/', import.meta.url));
  for (const f of ICONS) await copyFile(join(icons, f), join(assets, f));
  // Taskbar and Start sizes without the tile plate, in src-tauri/msix/Assets.
  const extra = fileURLToPath(new URL('../src-tauri/msix/Assets/', import.meta.url));
  for (const f of await readdir(extra)) await copyFile(join(extra, f), join(assets, f));
  await writeFile(join(folder, 'Package.appxmanifest'), text);
  console.log(`Laid out ${IDENTITY.name} ${msixVersion(version)} (${arch}) in ${folder}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
