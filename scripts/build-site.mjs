// Builds the sfDesk website from site/ into _site/, for GitHub Pages:
//   GITHUB_TOKEN=... GITHUB_REPOSITORY=owner/repo node scripts/build-site.mjs
// The download links, version and date come from the latest GitHub release, and
// the FAQ comes from the README, so the page never needs editing for a release.
// Without network access (and outside CI) it builds with links to the releases
// page instead, which is enough to preview the page locally.
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export const SITE_URL = 'https://iahmadezzat.github.io/sfdesk/';
const REPO_URL = 'https://github.com/iahmadezzat/sfdesk';
const STORE_URL = 'https://apps.microsoft.com/detail/9NH1W0H6HVBZ';
// The tour video in site/: update these when demo.mp4 is recorded again.
const VIDEO_DATE = '2026-12-07';
const VIDEO_DURATION = 'PT1M27S';

const ASSETS = {
  dl_mac_arm: /_aarch64\.dmg$/,
  dl_mac_intel: /_x64\.dmg$/,
  dl_win_x64: /_x64-setup\.exe$/,
  dl_win_msi: /_x64_[a-z]{2}-[A-Z]{2}\.msi$/,
  dl_win_arm: /_arm64-setup\.exe$/,
};

const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A link in the README, made absolute so it still works on the website. */
function absolute(url) {
  if (/^(https?:|mailto:)/.test(url)) return url;
  if (url.startsWith('#')) return `${REPO_URL}${url}`;
  return `${REPO_URL}/blob/main/${url.replace(/^\.\//, '')}`;
}

/** The README's inline Markdown (code, links, bold, italics) as HTML. */
export function inlineHtml(md) {
  const codes = [];
  let s = md.replace(/`([^`]+)`/g, (_, code) => `\u0000${codes.push(code) - 1}\u0000`);
  s = escapeHtml(s);
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, text, url) => `<a href="${escapeHtml(absolute(url))}">${text}</a>`);
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${escapeHtml(codes[Number(i)])}</code>`);
}

/** The same Markdown as plain text, for structured data. */
export function plainText(md) {
  return md
    .replace(/\[([^\]]+)\]\([^)\s]+\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1');
}

/** The questions and answers between the README's faq markers. */
export function readmeFaq(readme) {
  const m = readme.match(/<!-- faq:start -->([\s\S]*?)<!-- faq:end -->/);
  if (!m) throw new Error('README has no faq section');
  const items = [];
  for (const block of m[1].split(/^### /m).slice(1)) {
    const [question, ...rest] = block.split('\n');
    const paragraphs = rest.join('\n').split(/\n\s*\n/).map((p) => p.trim().replace(/\s*\n\s*/g, ' ')).filter(Boolean);
    if (!question.trim() || !paragraphs.length) throw new Error(`FAQ entry "${question.trim()}" has no answer`);
    items.push({ question: question.trim(), paragraphs });
  }
  if (!items.length) throw new Error('README faq section is empty');
  return items;
}

export function faqHtml(items) {
  return items
    .map(
      ({ question, paragraphs }) =>
        `<details class="faq-item">\n  <summary>${inlineHtml(question)}</summary>\n  <div class="faq-answer">${paragraphs.map((p) => `<p>${inlineHtml(p)}</p>`).join('')}</div>\n</details>`,
    )
    .join('\n');
}

/** Download links and version details from a GitHub release. */
export function releaseValues(release) {
  const values = {
    version: release.tag_name.replace(/^v/, ''),
    tag: release.tag_name,
    release_url: release.html_url,
    released_iso: release.published_at ? release.published_at.slice(0, 10) : '',
    released: release.published_at
      ? new Date(release.published_at).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' })
      : 'recently',
  };
  for (const [key, match] of Object.entries(ASSETS)) {
    const asset = release.assets.find((a) => match.test(a.name));
    // A missing installer falls back to the release page rather than a dead link.
    values[key] = asset ? asset.browser_download_url : release.html_url;
  }
  return values;
}

/** schema.org data for search engines: the app, its source code and the FAQ. */
export function structuredData(values, faq) {
  const app = {
    '@type': 'SoftwareApplication',
    '@id': `${SITE_URL}#app`,
    name: 'sfDesk',
    description:
      'A free, open-source desktop app for the Salesforce CLI (sf). Work with your orgs, SOQL queries, data imports and exports, Apex, debug logs, Apex jobs, deployments, Code Analyzer, packages, sandboxes, users and org backups using buttons instead of commands.',
    url: SITE_URL,
    applicationCategory: 'DeveloperApplication',
    applicationSubCategory: 'Salesforce developer tool',
    operatingSystem: 'macOS 12 or later, Windows 10, Windows 11',
    softwareVersion: values.version,
    ...(values.released_iso ? { dateModified: values.released_iso } : {}),
    softwareRequirements: 'Salesforce CLI (sf)',
    downloadUrl: `${REPO_URL}/releases/latest`,
    releaseNotes: `${REPO_URL}/blob/main/CHANGELOG.md`,
    license: 'https://www.apache.org/licenses/LICENSE-2.0',
    isAccessibleForFree: true,
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    image: `${SITE_URL}og.jpg`,
    screenshot: `${SITE_URL}screenshots/connections-macos.webp`,
    video: {
      '@type': 'VideoObject',
      name: 'A short tour of sfDesk',
      description:
        'sfDesk with made-up sample data: Connections, the command palette, a SOQL query with autocomplete, Apex jobs, comparing a deploy with the org, sandboxes, users and the Health Check.',
      thumbnailUrl: `${SITE_URL}demo-poster.jpg`,
      contentUrl: `${SITE_URL}demo.mp4`,
      uploadDate: VIDEO_DATE,
      duration: VIDEO_DURATION,
    },
    author: { '@type': 'Person', name: 'Ahmad Ezzat', url: 'https://ahmadezzat.me' },
    sameAs: [REPO_URL, STORE_URL],
    featureList: [
      'Manage Salesforce org connections: production, sandboxes, scratch orgs and Developer Edition',
      'Scratch org pools and expiry reminders',
      'SOQL queries with autocomplete, Tooling API and GraphQL',
      'Import CSV and Excel files with the Bulk API, and export records',
      'Copy records between a production org and its sandboxes, with their relationships',
      'Anonymous Apex, Apex tests and code coverage',
      'Debug logs with insights and trace flags',
      'Scheduled, batch, queueable and future Apex jobs: progress, errors and abort',
      'Deploy and retrieve metadata, compare with the org, follow deployment status',
      'Salesforce Code Analyzer scans and reports',
      'Unlocked and managed package versions',
      'Create, clone, refresh and delete sandboxes, with live progress',
      'Users: permission sets and groups, password resets, freeze, unlock and log in as',
      'Org backups of records, files and metadata, scheduled daily or weekly, with changes-only backups and history',
      'Org health check, limits, licenses and org comparison',
      'A built-in terminal with tabs that starts in your project folder',
    ],
  };
  const source = {
    '@type': 'SoftwareSourceCode',
    name: 'sfDesk source code',
    codeRepository: REPO_URL,
    programmingLanguage: ['Rust', 'TypeScript'],
    license: 'https://www.apache.org/licenses/LICENSE-2.0',
    targetProduct: { '@id': `${SITE_URL}#app` },
  };
  const questions = {
    '@type': 'FAQPage',
    mainEntity: faq.map(({ question, paragraphs }) => ({
      '@type': 'Question',
      name: plainText(question),
      acceptedAnswer: { '@type': 'Answer', text: paragraphs.map(plainText).join(' ') },
    })),
  };
  // "</" would end the script tag early, so it is escaped.
  return JSON.stringify({ '@context': 'https://schema.org', '@graph': [app, source, questions] }, null, 2).replace(/<\//g, '<\\/');
}

/** Fills {{name}} placeholders, and fails on any that has no value. */
export function fill(template, values) {
  return template.replace(/\{\{(\w+)\}\}/g, (whole, key) => {
    if (!(key in values)) throw new Error(`No value for ${whole}`);
    return values[key];
  });
}

export function sitemap(lastmod) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url>\n    <loc>${SITE_URL}</loc>\n${lastmod ? `    <lastmod>${lastmod}</lastmod>\n` : ''}  </url>\n</urlset>\n`;
}

async function latestRelease(repo) {
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'sfdesk-site' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers });
  if (!res.ok) throw new Error(`GitHub API: ${res.status} ${await res.text()}`);
  return res.json();
}

async function main() {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const out = `${root}_site/`;
  const repo = process.env.GITHUB_REPOSITORY || 'iahmadezzat/sfdesk';

  let release;
  try {
    release = await latestRelease(repo);
  } catch (e) {
    if (process.env.CI) throw e;
    console.warn(`${e.message}\nBuilding a preview with links to the releases page.`);
    release = { tag_name: 'v0.0.0', html_url: `${REPO_URL}/releases/latest`, published_at: null, assets: [] };
  }

  const faq = readmeFaq(await readFile(`${root}README.md`, 'utf8'));
  const values = releaseValues(release);
  values.faq = faqHtml(faq);
  values.structured_data = structuredData(values, faq);

  await rm(out, { recursive: true, force: true });
  await mkdir(`${out}screenshots`, { recursive: true });
  for (const name of await readdir(`${root}site`)) {
    if (name === 'index.html') continue;
    await copyFile(`${root}site/${name}`, `${out}${name}`);
  }
  await writeFile(`${out}index.html`, fill(await readFile(`${root}site/index.html`, 'utf8'), values));
  for (const name of await readdir(`${root}docs/screenshots`)) {
    if (name.endsWith('.webp')) await copyFile(`${root}docs/screenshots/${name}`, `${out}screenshots/${name}`);
  }
  await copyFile(`${root}src-tauri/icons/128x128@2x.png`, `${out}icon.png`);
  await copyFile(`${root}src-tauri/icons/32x32.png`, `${out}favicon.png`);
  await copyFile(`${root}llms.txt`, `${out}llms.txt`);
  await writeFile(`${out}sitemap.xml`, sitemap(values.released_iso));
  console.log(`Website built for ${release.tag_name} in _site/.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
