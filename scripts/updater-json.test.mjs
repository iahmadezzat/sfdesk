import { describe, expect, it } from 'vitest';
import { buildLatest, sigNames } from './updater-json.mjs';

const names = [
  'sfDesk_0.2.0_aarch64.dmg',
  'sfDesk_0.2.0_aarch64.app.tar.gz',
  'sfDesk_0.2.0_aarch64.app.tar.gz.sig',
  'sfDesk_0.2.0_x64.dmg',
  'sfDesk_0.2.0_x64.app.tar.gz',
  'sfDesk_0.2.0_x64.app.tar.gz.sig',
  'sfDesk_0.2.0_x64-setup.exe',
  'sfDesk_0.2.0_x64-setup.exe.sig',
  'sfDesk_0.2.0_x64_en-US.msi',
  'sfDesk_0.2.0_x64_en-US.msi.sig',
  'sfDesk_0.2.0_arm64-setup.exe',
  'sfDesk_0.2.0_arm64-setup.exe.sig',
];
const sigs = Object.fromEntries(names.filter((n) => n.endsWith('.sig')).map((n) => [n, `sig of ${n}\n`]));
const base = { repo: 'o/r', tag: 'v0.2.0', notes: 'Fixes', pubDate: '2026-12-01T10:00:00.000Z', names, sigs };

describe('updater-json', () => {
  it('lists a signed update for every platform and bundle', () => {
    const l = buildLatest(base);
    expect(l.version).toBe('0.2.0');
    expect(l.notes).toBe('Fixes');
    expect(Object.keys(l.platforms).sort()).toEqual(['darwin-aarch64', 'darwin-aarch64-app', 'darwin-x86_64', 'darwin-x86_64-app', 'windows-aarch64', 'windows-aarch64-nsis', 'windows-x86_64', 'windows-x86_64-msi', 'windows-x86_64-nsis']);
    expect(l.platforms['darwin-aarch64']).toEqual({ signature: 'sig of sfDesk_0.2.0_aarch64.app.tar.gz.sig', url: 'https://github.com/o/r/releases/download/v0.2.0/sfDesk_0.2.0_aarch64.app.tar.gz' });
    // Windows updates with the NSIS setup unless it was installed from the MSI.
    expect(l.platforms['windows-x86_64'].url).toMatch(/_x64-setup\.exe$/);
    expect(l.platforms['windows-x86_64-msi'].url).toMatch(/_x64_en-US\.msi$/);
  });

  it('refuses a release missing a platform or a signature', () => {
    expect(() => buildLatest({ ...base, names: names.filter((n) => !n.includes('arm64')) })).toThrow('windows-aarch64');
    const { ['sfDesk_0.2.0_x64.app.tar.gz.sig']: _, ...noMacSig } = sigs;
    expect(() => buildLatest({ ...base, sigs: noMacSig })).toThrow('darwin-x86_64');
    expect(() => buildLatest({ ...base, sigs: { ...sigs, 'sfDesk_0.2.0_aarch64.app.tar.gz.sig': '  ' } })).toThrow('darwin-aarch64');
  });

  it('downloads only the signatures it needs', () => {
    expect(sigNames(names)).toEqual(['sfDesk_0.2.0_aarch64.app.tar.gz.sig', 'sfDesk_0.2.0_x64.app.tar.gz.sig', 'sfDesk_0.2.0_x64-setup.exe.sig', 'sfDesk_0.2.0_x64_en-US.msi.sig', 'sfDesk_0.2.0_arm64-setup.exe.sig']);
    expect(sigNames(names.filter((n) => n !== 'sfDesk_0.2.0_x64-setup.exe.sig'))).not.toContain('sfDesk_0.2.0_x64-setup.exe.sig');
  });
});
