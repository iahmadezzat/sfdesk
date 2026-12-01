import { describe, expect, it } from 'vitest';
import { downloadSection, replaceSection, whatsNewSection } from './update-readme.mjs';

const release = {
  tag_name: 'v0.2.0',
  html_url: 'https://github.com/o/r/releases/tag/v0.2.0',
  published_at: '2026-12-01T10:00:00Z',
  body: '## [0.2.0](https://github.com/o/r/compare/v0.1.0...v0.2.0) (2026-12-01)\n\n### Features\n\n* add query tab\n',
  assets: [
    { name: 'sfDesk_0.2.0_aarch64.dmg', browser_download_url: 'https://x/a.dmg' },
    { name: 'sfDesk_0.2.0_x64.dmg', browser_download_url: 'https://x/b.dmg' },
    { name: 'sfDesk_0.2.0_x64-setup.exe', browser_download_url: 'https://x/c.exe' },
    { name: 'sfDesk_0.2.0_x64_en-US.msi', browser_download_url: 'https://x/d.msi' },
    { name: 'sfDesk_0.2.0_arm64-setup.exe', browser_download_url: 'https://x/e.exe' },
    { name: 'latest.json', browser_download_url: 'https://x/latest.json' },
  ],
};

describe('update-readme', () => {
  it('lists one download per platform', () => {
    const s = downloadSection(release);
    expect(s).toContain('[sfDesk v0.2.0]');
    expect(s).toContain('released 2026-12-01');
    expect(s).toContain('| macOS, Apple silicon | [sfDesk_0.2.0_aarch64.dmg](https://x/a.dmg) |');
    expect(s).toContain('| Windows, ARM | [sfDesk_0.2.0_arm64-setup.exe](https://x/e.exe) |');
    expect(s).not.toContain('latest.json');
  });

  it('says so while installers are still building', () => {
    expect(downloadSection({ ...release, assets: [] })).toContain('still being built');
  });

  it('drops the version heading from release notes', () => {
    const s = whatsNewSection(release);
    expect(s.startsWith('**v0.2.0**')).toBe(true);
    expect(s).not.toContain('compare/v0.1.0');
    expect(s).toContain('#### Features');
  });

  it('replaces only the marked section', () => {
    const text = 'a\n<!-- download:start -->\nold\n<!-- download:end -->\nb';
    expect(replaceSection(text, 'download', 'new')).toBe('a\n<!-- download:start -->\nnew\n<!-- download:end -->\nb');
    expect(() => replaceSection('none', 'download', 'x')).toThrow();
  });

  it('keeps dollar signs in release notes as written', () => {
    const text = 'a\n<!-- whats-new:start -->\nold\n<!-- whats-new:end -->\nb';
    const notes = 'Costs $1 and $& less, see $` and $\'';
    expect(replaceSection(text, 'whats-new', notes)).toBe(`a\n<!-- whats-new:start -->\n${notes}\n<!-- whats-new:end -->\nb`);
  });
});
