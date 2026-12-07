import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { faqHtml, fill, inlineHtml, plainText, readmeFaq, releaseValues, sitemap, structuredData } from './build-site.mjs';

const release = {
  tag_name: 'v0.2.7',
  html_url: 'https://github.com/o/r/releases/tag/v0.2.7',
  published_at: '2026-12-06T21:30:00Z',
  assets: [
    { name: 'sfDesk_0.2.7_aarch64.dmg', browser_download_url: 'https://x/a.dmg' },
    { name: 'sfDesk_0.2.7_x64.dmg', browser_download_url: 'https://x/b.dmg' },
    { name: 'sfDesk_0.2.7_x64-setup.exe', browser_download_url: 'https://x/c.exe' },
    { name: 'sfDesk_0.2.7_x64_en-US.msi', browser_download_url: 'https://x/d.msi' },
    { name: 'sfDesk_0.2.7_arm64-setup.exe', browser_download_url: 'https://x/e.exe' },
    { name: 'latest.json', browser_download_url: 'https://x/latest.json' },
  ],
};

const readme = `# sfDesk

## FAQ

<!-- faq:start -->
### Is sfDesk free?

Yes. It's **free** under the [Apache 2.0](LICENSE) license.

### Can I see the commands?

Turn on *Show sf commands*, and every button shows its \`sf <command>\`.
Even across lines.

A second paragraph.
<!-- faq:end -->

## What's new
`;

describe('build-site', () => {
  it('reads the FAQ from the README', () => {
    const faq = readmeFaq(readme);
    expect(faq.map((f) => f.question)).toEqual(['Is sfDesk free?', 'Can I see the commands?']);
    expect(faq[1].paragraphs).toEqual(['Turn on *Show sf commands*, and every button shows its `sf <command>`. Even across lines.', 'A second paragraph.']);
    expect(() => readmeFaq('no faq here')).toThrow();
    expect(() => readmeFaq('<!-- faq:start -->\n### Empty?\n<!-- faq:end -->')).toThrow('no answer');
  });

  it('turns README Markdown into safe HTML with links that work on the website', () => {
    expect(inlineHtml('Yes. It\'s **free** under the [Apache 2.0](LICENSE) license.')).toBe(
      'Yes. It\'s <strong>free</strong> under the <a href="https://github.com/iahmadezzat/sfdesk/blob/main/LICENSE">Apache 2.0</a> license.',
    );
    expect(inlineHtml('[site](https://ahmadezzat.me) and [faq](#faq)')).toBe(
      '<a href="https://ahmadezzat.me">site</a> and <a href="https://github.com/iahmadezzat/sfdesk#faq">faq</a>',
    );
    expect(inlineHtml('*Show* `a <b> & **c**` <script>')).toBe('<em>Show</em> <code>a &lt;b&gt; &amp; **c**</code> &lt;script&gt;');
  });

  it('writes plain text for structured data', () => {
    expect(plainText('It\'s **free**, see [here](LICENSE) and *run* `sf`.')).toBe('It\'s free, see here and run sf.');
  });

  it('builds collapsible FAQ entries', () => {
    const html = faqHtml(readmeFaq(readme));
    expect(html).toContain('<summary>Is sfDesk free?</summary>');
    expect(html).toContain('<p>A second paragraph.</p>');
    expect(html.match(/<details/g)).toHaveLength(2);
  });

  it('links each installer and dates the release', () => {
    const v = releaseValues(release);
    expect(v.version).toBe('0.2.7');
    expect(v.released).toBe('December 6, 2026');
    expect(v.released_iso).toBe('2026-12-06');
    expect(v.dl_mac_arm).toBe('https://x/a.dmg');
    expect(v.dl_mac_intel).toBe('https://x/b.dmg');
    expect(v.dl_win_x64).toBe('https://x/c.exe');
    expect(v.dl_win_msi).toBe('https://x/d.msi');
    expect(v.dl_win_arm).toBe('https://x/e.exe');
  });

  it('falls back to the release page for a missing installer', () => {
    const v = releaseValues({ ...release, assets: [] });
    expect(v.dl_mac_arm).toBe(release.html_url);
    expect(releaseValues({ ...release, published_at: null }).released).toBe('recently');
  });

  it('describes the app and FAQ for search engines', () => {
    const json = structuredData(releaseValues(release), readmeFaq(readme));
    const data = JSON.parse(json);
    const [app, source, faq] = data['@graph'];
    expect(app['@type']).toBe('SoftwareApplication');
    expect(app.softwareVersion).toBe('0.2.7');
    expect(app.offers.price).toBe('0');
    expect(source.codeRepository).toBe('https://github.com/iahmadezzat/sfdesk');
    expect(app.video).toMatchObject({ '@type': 'VideoObject', contentUrl: 'https://iahmadezzat.github.io/sfdesk/demo.mp4' });
    expect(faq.mainEntity[0]).toEqual({
      '@type': 'Question',
      name: 'Is sfDesk free?',
      acceptedAnswer: { '@type': 'Answer', text: "Yes. It's free under the Apache 2.0 license." },
    });
    expect(structuredData(releaseValues(release), [{ question: 'Q', paragraphs: ['</script>'] }])).not.toContain('</script>');
  });

  it('fills placeholders and refuses unknown ones', () => {
    expect(fill('a {{x}} b {{x}}', { x: '$&1' })).toBe('a $&1 b $&1');
    expect(() => fill('{{missing}}', {})).toThrow('{{missing}}');
  });

  it('writes a sitemap for the page', () => {
    expect(sitemap('2026-12-06')).toContain('<loc>https://iahmadezzat.github.io/sfdesk/</loc>');
    expect(sitemap('2026-12-06')).toContain('<lastmod>2026-12-06</lastmod>');
    expect(sitemap('')).not.toContain('lastmod');
  });

  it('has a value for every placeholder in the page, and a FAQ in the README', async () => {
    const page = await readFile(new URL('../site/index.html', import.meta.url), 'utf8');
    const faq = readmeFaq(await readFile(new URL('../README.md', import.meta.url), 'utf8'));
    const values = { ...releaseValues(release), faq: faqHtml(faq), structured_data: structuredData(releaseValues(release), faq) };
    const html = fill(page, values);
    expect(html).not.toMatch(/\{\{\w+\}\}/);
    expect(faq.length).toBeGreaterThan(5);
  });
});
