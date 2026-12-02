import { describe, expect, it } from 'vitest';
import { caskFile, digestOf, dmgAssets } from './homebrew-cask.mjs';

const arm = 'a'.repeat(64);
const intel = 'b'.repeat(64);
const base = { repo: 'o/r', version: '0.2.2', sha256: { arm, intel } };

describe('homebrew-cask', () => {
  it('writes the version, both checksums and the download URL', () => {
    const cask = caskFile(base);
    expect(cask).toContain('cask "sfdesk" do');
    expect(cask).toContain('version "0.2.2"');
    expect(cask).toContain(`sha256 arm:   "${arm}",\n         intel: "${intel}"`);
    expect(cask).toContain('url "https://github.com/o/r/releases/download/v#{version}/sfDesk_#{version}_#{arch}.dmg"');
    expect(cask).toContain('arch arm: "aarch64", intel: "x64"');
    // The app updates itself, so brew upgrade leaves it alone.
    expect(cask).toContain('auto_updates true');
    // Homebrew reads a bare macOS name as the oldest version the app runs on.
    expect(cask).toContain('depends_on macos: :monterey');
    expect(cask.endsWith('end\n')).toBe(true);
  });

  it('refuses values that would make a broken or unsafe cask', () => {
    expect(() => caskFile({ ...base, version: '0.2.2"; system "x' })).toThrow('version');
    expect(() => caskFile({ ...base, version: 'v0.2.2' })).toThrow('version');
    expect(() => caskFile({ ...base, sha256: { arm } })).toThrow('intel');
    expect(() => caskFile({ ...base, sha256: { arm: 'XYZ', intel } })).toThrow('arm');
    expect(() => caskFile({ ...base, repo: 'o/r"' })).toThrow('repository');
  });

  it('finds the disk image for each Mac by the name the cask downloads', () => {
    const assets = [
      { name: 'sfDesk_0.2.2_aarch64.app.tar.gz' },
      { name: 'sfDesk_0.2.2_aarch64.dmg', id: 1 },
      { name: 'sfDesk_0.2.2_x64.dmg', id: 2 },
      { name: 'sfDesk_0.2.2_x64-setup.exe' },
    ];
    const found = dmgAssets('0.2.2', assets);
    expect(found.arm.id).toBe(1);
    expect(found.intel.id).toBe(2);
    expect(() => dmgAssets('0.2.3', assets)).toThrow('sfDesk_0.2.3_aarch64.dmg');
    expect(() => dmgAssets('0.2.2', assets.filter((a) => a.id !== 2))).toThrow('sfDesk_0.2.2_x64.dmg');
  });

  it('reads the checksum GitHub records for an upload', () => {
    expect(digestOf({ digest: `sha256:${arm}` })).toBe(arm);
    expect(digestOf({ digest: null })).toBeNull();
    expect(digestOf({})).toBeNull();
    expect(digestOf({ digest: 'sha512:abc' })).toBeNull();
  });
});
