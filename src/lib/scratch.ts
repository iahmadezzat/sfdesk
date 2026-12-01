// Scratch org definitions: the editions and features sfDesk offers, reading a
// definition file the person picks, and building the one sf receives.
// Names follow Salesforce's "Scratch Org Features" and "Build Your Own Scratch
// Org Definition File" pages, and the full list in scratch-features.ts.

import { FEATURE_LIST } from './scratch-features';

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
  /** A short description, or empty when there isn't one. */
  desc: string;
  /** Shown first, in the most used list. */
  common: boolean;
  /** Takes a number, like MaxCustomLabels:5. */
  number: boolean;
}

/** The most used features, with what each one turns on. */
const COMMON: Record<string, string> = {
  API: 'SOAP, Streaming and Bulk APIs',
  AuthorApex: 'View and change Apex code',
  DebugApex: 'Apex Interactive Debugger',
  Interaction: 'Screen and autolaunched flows',
  EnableSetPasswordInApi: 'Set user passwords through the API',
  EventLogFile: 'API access to event log files',
  PlatformCache: 'Platform Cache with 3 MB',
  PersonAccounts: 'Person accounts',
  ContactsToMultipleAccounts: 'Relate a contact to several accounts',
  StateAndCountryPicklist: 'State and country picklists',
  MarketingUser: 'Campaigns',
  LightningSalesConsole: 'One Lightning Sales Console license',
  ServiceCloud: 'Service Cloud license',
  ServiceUser: 'One Service Cloud user license',
  LightningServiceConsole: 'Lightning Service Console license',
  Entitlements: 'Entitlements for service agreements',
  Knowledge: 'Salesforce Knowledge articles',
  Communities: 'Experience Cloud sites',
  Sites: 'Public Salesforce Sites',
  Chatbot: 'Build and deploy bots',
  ForceComPlatform: 'One Salesforce Platform user license',
  DevelopmentWave: 'CRM Analytics development',
  CustomerDataPlatform: 'Data Cloud license',
  HealthCloudAddOn: 'Health Cloud',
};

/** The most used features first, then every other feature Salesforce lists, A to Z. Anything else can be typed in by name. */
export const FEATURES: Feature[] = [
  ...Object.entries(COMMON).map(([name, desc]) => ({ name, desc, common: true, number: false })),
  ...FEATURE_LIST.filter(([name]) => !(name in COMMON))
    .map(([name, desc, number]) => ({ name, desc, common: false, number: !!number }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' })),
];

/** The name part of a feature, without its number: MaxCustomLabels:5 gives MaxCustomLabels. */
export function featureBase(feature: string): string {
  return feature.split(':')[0].trim();
}

/** The listed feature with this name, in any letter case. */
export function findFeature(name: string): Feature | undefined {
  const base = featureBase(name).toLowerCase();
  return FEATURES.find((f) => f.name.toLowerCase() === base);
}

/** A feature name as sf takes it: a plain name, or a name and a number like MaxCustomLabels:5. Matches the Rust check. */
export function validFeature(name: string): boolean {
  return /^[A-Za-z][A-Za-z0-9_]{0,79}(:[0-9]{1,9})?$/.test(name);
}

/** Case-insensitive, so a typed "multicurrency" matches the catalog's spelling. */
export function canonicalFeature(name: string): string {
  const n = name.trim();
  const qty = n.split(':')[1];
  const known = findFeature(n);
  return known ? (qty !== undefined ? `${known.name}:${qty}` : known.name) : n;
}

/** Why a feature can't be used as written, or null when it can. */
export function featureProblem(feature: string): string | null {
  if (!validFeature(feature)) return `"${feature}" isn't a feature name. Use letters and numbers, like PersonAccounts or MaxCustomLabels:5.`;
  const known = findFeature(feature);
  if (known?.number && !feature.includes(':')) return `${known.name} needs a number, like ${known.name}:5.`;
  return null;
}

/** Adds a feature, or replaces the one with the same name (so MaxCustomLabels:5 replaces MaxCustomLabels:1). */
export function withFeature(list: string[], feature: string): string[] {
  const base = featureBase(feature).toLowerCase();
  const i = list.findIndex((f) => featureBase(f).toLowerCase() === base);
  if (i < 0) return [...list, feature];
  return list.map((f, j) => (j === i ? feature : f));
}

export function withoutFeature(list: string[], feature: string): string[] {
  const base = featureBase(feature).toLowerCase();
  return list.filter((f) => featureBase(f).toLowerCase() !== base);
}

/** Turns a feature on or off. A listed feature that takes a number starts at 1. */
export function toggledFeatures(list: string[], name: string): string[] {
  if (chosen(list, featureBase(name))) return withoutFeature(list, name);
  const entry = !name.includes(':') && findFeature(name)?.number ? `${name}:1` : name;
  return withFeature(list, entry);
}

/** The chosen entry for a listed feature, like MaxCustomLabels:5, or undefined when it isn't chosen. */
export function chosen(list: string[], name: string): string | undefined {
  const base = name.toLowerCase();
  return list.find((f) => featureBase(f).toLowerCase() === base);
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
