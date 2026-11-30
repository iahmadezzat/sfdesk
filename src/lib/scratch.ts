// Scratch org definitions: the editions and features sfDesk offers, reading a
// definition file the person picks, and building the one sf receives.
// Names follow Salesforce's "Scratch Org Features" and "Build Your Own Scratch
// Org Definition File" pages.

export type EditionKey = 'developer' | 'enterprise' | 'group' | 'professional' | 'partner-developer' | 'partner-enterprise' | 'partner-group' | 'partner-professional';

export const EDITIONS: { key: EditionKey; label: string }[] = [
  { key: 'developer', label: 'Developer' },
  { key: 'enterprise', label: 'Enterprise' },
  { key: 'professional', label: 'Professional' },
  { key: 'group', label: 'Group' },
  { key: 'partner-developer', label: 'Partner Developer' },
  { key: 'partner-enterprise', label: 'Partner Enterprise' },
  { key: 'partner-professional', label: 'Partner Professional' },
  { key: 'partner-group', label: 'Partner Group' },
];

export interface Feature {
  name: string;
  desc: string;
  group: 'Building' | 'Sales and service' | 'Sites and more';
}

/** Commonly used features. Anything else can be typed in by name. */
export const FEATURES: Feature[] = [
  { name: 'API', desc: 'SOAP, Streaming and Bulk APIs', group: 'Building' },
  { name: 'AuthorApex', desc: 'View and change Apex code', group: 'Building' },
  { name: 'DebugApex', desc: 'Apex Interactive Debugger', group: 'Building' },
  { name: 'Interaction', desc: 'Screen and autolaunched flows', group: 'Building' },
  { name: 'EnableSetPasswordInApi', desc: 'Set user passwords through the API', group: 'Building' },
  { name: 'EventLogFile', desc: 'API access to event log files', group: 'Building' },
  { name: 'PlatformCache', desc: 'Platform Cache with 3 MB', group: 'Building' },
  { name: 'PersonAccounts', desc: 'Person accounts', group: 'Sales and service' },
  { name: 'ContactsToMultipleAccounts', desc: 'Relate a contact to several accounts', group: 'Sales and service' },
  { name: 'StateAndCountryPicklist', desc: 'State and country picklists', group: 'Sales and service' },
  { name: 'MarketingUser', desc: 'Campaigns', group: 'Sales and service' },
  { name: 'LightningSalesConsole', desc: 'One Lightning Sales Console license', group: 'Sales and service' },
  { name: 'ServiceCloud', desc: 'Service Cloud license', group: 'Sales and service' },
  { name: 'ServiceUser', desc: 'One Service Cloud user license', group: 'Sales and service' },
  { name: 'LightningServiceConsole', desc: 'Lightning Service Console license', group: 'Sales and service' },
  { name: 'Entitlements', desc: 'Entitlements for service agreements', group: 'Sales and service' },
  { name: 'Knowledge', desc: 'Salesforce Knowledge articles', group: 'Sales and service' },
  { name: 'Communities', desc: 'Experience Cloud sites', group: 'Sites and more' },
  { name: 'Sites', desc: 'Public Salesforce Sites', group: 'Sites and more' },
  { name: 'Chatbot', desc: 'Build and deploy bots', group: 'Sites and more' },
  { name: 'ForceComPlatform', desc: 'One Salesforce Platform user license', group: 'Sites and more' },
  { name: 'DevelopmentWave', desc: 'CRM Analytics development', group: 'Sites and more' },
  { name: 'CustomerDataPlatform', desc: 'Data Cloud license', group: 'Sites and more' },
  { name: 'HealthCloudAddOn', desc: 'Health Cloud', group: 'Sites and more' },
];

/** A feature name as sf takes it: a plain name, or a name and a number like MaxCustomLabels:5. Matches the Rust check. */
export function validFeature(name: string): boolean {
  return /^[A-Za-z][A-Za-z0-9_]{0,79}(:[0-9]{1,9})?$/.test(name);
}

/** Case-insensitive, so a typed "multicurrency" matches the catalog's spelling. */
export function canonicalFeature(name: string): string {
  const n = name.trim();
  const [base, qty] = n.split(':');
  const known = FEATURES.find((f) => f.name.toLowerCase() === base.toLowerCase());
  return known ? (qty !== undefined ? `${known.name}:${qty}` : known.name) : n;
}

export function editionFromText(v: unknown): EditionKey | null {
  const k = String(v ?? '').trim().toLowerCase().replace(/\s+/g, '-');
  return EDITIONS.some((e) => e.key === k) ? (k as EditionKey) : null;
}

export interface ScratchFile {
  name: string;
  /** Everything in the file except edition and features, which the form shows and edits. */
  rest: Record<string, unknown>;
}

/** Reads a definition file the person picked. Throws a readable message when it can't be used. */
export function parseScratchDef(text: string, name: string): { file: ScratchFile; edition: EditionKey | null; features: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`${name} isn't valid JSON.`);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${name} isn't a scratch org definition.`);
  const { edition, features, ...rest } = raw as Record<string, unknown>;
  let ed: EditionKey | null = null;
  if (edition !== undefined) {
    ed = editionFromText(edition);
    if (!ed) throw new Error(`${name} uses the edition "${String(edition)}", which a scratch org can't use.`);
  }
  const list = Array.isArray(features) ? features.map(String) : typeof features === 'string' ? features.split(/[;,]/) : [];
  const clean = list.map((f) => canonicalFeature(f)).filter(Boolean);
  const bad = clean.find((f) => !validFeature(f));
  if (bad) throw new Error(`${name} has a feature sfDesk can't pass on: "${bad}".`);
  return { file: { name, rest }, edition: ed, features: [...new Set(clean)] };
}

/** The definition sf receives: the picked file (if any), with the form's edition and features. */
export function buildDefinition(file: ScratchFile | null, edition: EditionKey, features: string[]): Record<string, unknown> {
  const def: Record<string, unknown> = { ...(file?.rest ?? {}) };
  def.edition = EDITIONS.find((e) => e.key === edition)?.label ?? 'Developer';
  if (features.length) def.features = features;
  // Experience Cloud sites only work with this setting on, so turn it on with the feature.
  if (features.some((f) => f.toLowerCase() === 'communities')) {
    const settings = { ...((def.settings as Record<string, unknown> | undefined) ?? {}) };
    settings.communitiesSettings = { enableNetworksEnabled: true, ...((settings.communitiesSettings as Record<string, unknown> | undefined) ?? {}) };
    def.settings = settings;
  }
  return def;
}

/** How many org settings a definition carries, for a short summary line. */
export function settingsCount(file: ScratchFile | null): number {
  const s = file?.rest.settings;
  return s && typeof s === 'object' ? Object.keys(s).length : 0;
}
