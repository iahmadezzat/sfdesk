import { describe, expect, it } from 'vitest';
import { INSTALLERS, META, PACKAGE_ID, manifestDir, manifests, setupAssets } from './winget-manifests.mjs';

const x64 = 'a'.repeat(64);
const arm64 = 'b'.repeat(64);
const base = { repo: 'o/r', version: '0.2.11', date: '2026-12-10', sha256: { x64, arm64 } };

describe('winget-manifests', () => {
  it('writes the three files winget-pkgs keeps for a version', () => {
    const files = manifests(base);
    expect(Object.keys(files).sort()).toEqual([`${PACKAGE_ID}.installer.yaml`, `${PACKAGE_ID}.locale.en-US.yaml`, `${PACKAGE_ID}.yaml`]);
    for (const text of Object.values(files)) {
      expect(text).toContain(`PackageIdentifier: ${PACKAGE_ID}\nPackageVersion: 0.2.11\n`);
      expect(text.endsWith('ManifestVersion: 1.10.0\n')).toBe(true);
    }
    expect(manifestDir('0.2.11')).toBe('manifests/a/AhmadEzzat/sfDesk/0.2.11');
  });

  it('lists both NSIS setups with their checksums, installed for the current user', () => {
    const text = manifests(base)[`${PACKAGE_ID}.installer.yaml`];
    expect(text).toContain('InstallerType: nullsoft\nScope: user\n');
    expect(text).toContain(`- Architecture: x64
  InstallerUrl: https://github.com/o/r/releases/download/v0.2.11/sfDesk_0.2.11_x64-setup.exe
  InstallerSha256: ${x64.toUpperCase()}`);
    expect(text).toContain(`- Architecture: arm64
  InstallerUrl: https://github.com/o/r/releases/download/v0.2.11/sfDesk_0.2.11_arm64-setup.exe
  InstallerSha256: ${arm64.toUpperCase()}`);
    expect(text).toContain('ReleaseDate: 2026-12-10\n');
    // The uninstall entry Tauri's NSIS setup writes, so winget finds the installed copy.
    expect(text).toContain('ProductCode: sfDesk\n');
    expect(text).toContain('DefaultInstallLocation: "%LocalAppData%\\\\sfDesk"');
    expect(text).not.toContain('.msi');
  });

  it('describes sfDesk with the names the installers use', () => {
    const text = manifests(base)[`${PACKAGE_ID}.locale.en-US.yaml`];
    expect(META.name).toBe('sfDesk');
    expect(text).toContain(`Publisher: ${META.publisher}\n`);
    expect(text).toContain('PackageName: sfDesk\n');
    expect(text).toContain('License: Apache-2.0\n');
    expect(text).toContain('Moniker: sfdesk\n');
    expect(text).toContain('ReleaseNotesUrl: https://github.com/o/r/releases/tag/v0.2.11\n');
    expect(text).toContain('PublisherSupportUrl: https://github.com/o/r/issues\n');
    // Every tag is lower case without spaces, as winget-pkgs asks.
    for (const tag of META.tags) expect(tag).toMatch(/^[a-z0-9-]{1,40}$/);
  });

  it('refuses values that would make a broken listing', () => {
    expect(() => manifests({ ...base, version: 'v0.2.11' })).toThrow('version');
    expect(() => manifests({ ...base, version: '0.2.11\nInstallerUrl: x' })).toThrow('version');
    expect(() => manifests({ ...base, date: '2026-12-10T08:00:00Z' })).toThrow('date');
    expect(() => manifests({ ...base, sha256: { x64 } })).toThrow('arm64');
    expect(() => manifests({ ...base, sha256: { x64: 'XYZ', arm64 } })).toThrow('x64');
    expect(() => manifests({ ...base, repo: 'o/r"' })).toThrow('repository');
  });

  it('finds the setup for each architecture by the name the manifest links to', () => {
    const assets = [
      { name: 'sfDesk_0.2.11_x64-setup.exe', id: 1 },
      { name: 'sfDesk_0.2.11_x64-setup.exe.sig' },
      { name: 'sfDesk_0.2.11_x64_en-US.msi' },
      { name: 'sfDesk_0.2.11_arm64-setup.exe', id: 2 },
    ];
    const found = setupAssets('0.2.11', assets);
    expect(found.x64.id).toBe(1);
    expect(found.arm64.id).toBe(2);
    expect(Object.keys(found)).toEqual(INSTALLERS.map((i) => i.architecture));
    expect(() => setupAssets('0.2.12', assets)).toThrow('sfDesk_0.2.12_x64-setup.exe');
    expect(() => setupAssets('0.2.11', assets.filter((a) => a.id !== 2))).toThrow('sfDesk_0.2.11_arm64-setup.exe');
  });
});
