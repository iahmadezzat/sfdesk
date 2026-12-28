import { describe, expect, it } from 'vitest';
import { IDENTITY, MIN_WINDOWS, manifest, msixVersion } from './msix-package.mjs';

describe('msix-package', () => {
  it('turns a release version into a Store package version', () => {
    expect(msixVersion('1.0.0')).toBe('1.0.0.0');
    expect(msixVersion('1.2.11')).toBe('1.2.11.0');
    expect(() => msixVersion('0.2.11')).toThrow(/starting with 0/);
    expect(() => msixVersion('1.2.70000')).toThrow(/65535/);
    expect(() => msixVersion('1.2.0-beta.1')).toThrow(/plain/);
  });

  it('declares the identity Partner Center gave sfDesk', () => {
    const text = manifest({ version: '1.2.3', arch: 'arm64' });
    expect(text).toContain(`<Identity Name="${IDENTITY.name}" Publisher="${IDENTITY.publisher}" Version="1.2.3.0" ProcessorArchitecture="arm64" />`);
    expect(text).toContain('<PublisherDisplayName>Ahmad Ezzat</PublisherDisplayName>');
    expect(text).toContain('<DisplayName>sfDesk</DisplayName>');
    expect(() => manifest({ version: '1.2.3', arch: 'x86' })).toThrow(/architecture/);
  });

  it('runs the app as a full-trust desktop app with no other restricted capability', () => {
    const text = manifest({ version: '1.2.3', arch: 'x64' });
    expect(text).toContain('Executable="sfDesk.exe" EntryPoint="Windows.FullTrustApplication"');
    expect(text).toContain('<rescap:Capability Name="runFullTrust" />');
    // Microsoft turned down unvirtualizedResources (2026-12-28), and the
    // virtualization switches need it.
    expect([...text.matchAll(/<rescap:Capability Name="(\w+)"/g)].map((m) => m[1])).toEqual(['runFullTrust']);
    expect(text).not.toContain('Virtualization');
    expect(text).toContain(`MinVersion="${MIN_WINDOWS}"`);
  });

  it('points only at logos the package carries', () => {
    const text = manifest({ version: '1.2.3', arch: 'x64' });
    const logos = [...text.matchAll(/Assets\\([\w.]+\.png)/g)].map((m) => m[1]).sort();
    expect(logos).toEqual(['Square150x150Logo.png', 'Square44x44Logo.png', 'Square71x71Logo.png', 'StoreLogo.png']);
  });
});
