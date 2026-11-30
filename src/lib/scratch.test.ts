import { describe, expect, it } from 'vitest';
import { buildDefinition, canonicalFeature, chosen, editionFromText, FEATURES, featureProblem, parseScratchDef, settingsCount, validFeature, withFeature, withoutFeature } from './scratch';

describe('scratch org definitions', () => {
  it('accepts plain feature names and names with a number', () => {
    expect(validFeature('PersonAccounts')).toBe(true);
    expect(validFeature('MaxCustomLabels:5')).toBe(true);
    expect(validFeature('Person Accounts')).toBe(false);
    expect(validFeature('--target-org')).toBe(false);
    expect(validFeature('Labels:')).toBe(false);
    expect(canonicalFeature('personaccounts')).toBe('PersonAccounts');
    expect(canonicalFeature('platformcache')).toBe('PlatformCache');
    expect(canonicalFeature('SomethingNew:3')).toBe('SomethingNew:3');
  });

  it('lists every feature once, most used first', () => {
    expect(FEATURES.length).toBeGreaterThan(300);
    expect(new Set(FEATURES.map((f) => f.name.toLowerCase())).size).toBe(FEATURES.length);
    expect(FEATURES.every((f) => validFeature(f.name))).toBe(true);
    const firstOther = FEATURES.findIndex((f) => !f.common);
    expect(FEATURES.slice(firstOther).every((f) => !f.common)).toBe(true);
    expect(FEATURES.find((f) => f.name === 'MaxCustomLabels')?.number).toBe(true);
    expect(FEATURES.find((f) => f.name === 'FieldService')?.number).toBe(true);
    expect(FEATURES.find((f) => f.name === 'CPQ')?.number).toBe(false);
  });

  it('keeps one entry per feature, with its number', () => {
    expect(canonicalFeature('maxcustomlabels:5')).toBe('MaxCustomLabels:5');
    let list = withFeature(['API'], 'MaxCustomLabels:1');
    list = withFeature(list, 'MaxCustomLabels:5');
    expect(list).toEqual(['API', 'MaxCustomLabels:5']);
    expect(chosen(list, 'MaxCustomLabels')).toBe('MaxCustomLabels:5');
    expect(withoutFeature(list, 'MaxCustomLabels:5')).toEqual(['API']);
    expect(featureProblem('MaxCustomLabels')).toContain('needs a number');
    expect(featureProblem('MaxCustomLabels:5')).toBe(null);
    expect(featureProblem('Bad Name')).toContain("isn't a feature name");
  });

  it('reads editions written either way', () => {
    expect(editionFromText('Developer')).toBe('developer');
    expect(editionFromText('Partner Developer')).toBe('partner-developer');
    expect(editionFromText('partner-group')).toBe('partner-group');
    expect(editionFromText('Unlimited')).toBe(null);
  });

  it('reads a project-scratch-def.json file', () => {
    const text = JSON.stringify({
      orgName: 'Acme',
      edition: 'Enterprise',
      features: ['EnableSetPasswordInApi', 'communities'],
      settings: { lightningExperienceSettings: { enableS1DesktopEnabled: true }, mobileSettings: { enableS1EncryptedStoragePref2: false } },
    });
    const r = parseScratchDef(text, 'project-scratch-def.json');
    expect(r.edition).toBe('enterprise');
    expect(r.features).toEqual(['EnableSetPasswordInApi', 'Communities']);
    expect(r.file.rest.orgName).toBe('Acme');
    expect(r.file.rest).not.toHaveProperty('features');
    expect(settingsCount(r.file)).toBe(2);
  });

  it('explains files it cannot use', () => {
    expect(() => parseScratchDef('{oops', 'a.json')).toThrow("a.json isn't valid JSON.");
    expect(() => parseScratchDef('[1]', 'a.json')).toThrow("isn't a scratch org definition");
    expect(() => parseScratchDef('{"edition":"Ultimate"}', 'a.json')).toThrow('Ultimate');
    expect(() => parseScratchDef('{"features":["Bad Name"]}', 'a.json')).toThrow('Bad Name');
  });

  it('builds the definition sf receives', () => {
    expect(buildDefinition(null, 'developer', [])).toEqual({ edition: 'Developer' });
    const file = { name: 'x.json', rest: { orgName: 'Acme', settings: { communitiesSettings: { enableOotbProfExtUserOpsEnable: true } } } };
    expect(buildDefinition(file, 'partner-developer', ['Communities'])).toEqual({
      orgName: 'Acme',
      edition: 'Partner Developer',
      features: ['Communities'],
      settings: { communitiesSettings: { enableNetworksEnabled: true, enableOotbProfExtUserOpsEnable: true } },
    });
  });
});
