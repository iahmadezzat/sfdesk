import { describe, expect, it } from 'vitest';
import { TERMINAL_STYLES, cleanFont, hasFont, isTerminalStyle, onlyShade, terminalColors, terminalFont } from './terminal-styles';

const light = { dark: false, codeTheme: 'sfdesk' };
const dark = { dark: true, codeTheme: 'sfdesk' };
const luminance = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};

describe('terminalColors', () => {
  it('follows the code colors for "Same as app"', () => {
    expect(terminalColors({ style: 'app', shade: 'app' }, { dark: false, codeTheme: 'dracula' })).toMatchObject({ background: '#282a36', foreground: '#f8f8f2' });
    expect(terminalColors({ style: 'app', shade: 'app' }, light).background).toBe('#ffffff');
    expect(terminalColors({ style: 'app', shade: 'app' }, dark).background).toBe('#1b1c20');
  });

  it('can be dark in a light app, and light in a dark one', () => {
    expect(terminalColors({ style: 'app', shade: 'dark' }, light).background).toBe('#1b1c20');
    expect(terminalColors({ style: 'github', shade: 'dark' }, light).background).toBe('#0d1117');
    expect(terminalColors({ style: 'github', shade: 'light' }, dark).background).toBe('#ffffff');
    expect(terminalColors({ style: 'github', shade: 'app' }, dark).background).toBe('#0d1117');
  });

  it('stays dark for styles that only are', () => {
    expect(terminalColors({ style: 'nord', shade: 'light' }, light).background).toBe('#2e3440');
    expect(onlyShade('nord', 'sfdesk')).toBe('dark');
    expect(onlyShade('gruvbox', 'sfdesk')).toBeNull();
    expect(onlyShade('app', 'sfdesk')).toBeNull();
    expect(onlyShade('app', 'monokai')).toBe('dark');
  });

  it('has whole, readable colors for every style', () => {
    for (const { key } of TERMINAL_STYLES) {
      for (const shade of ['light', 'dark'] as const) {
        const c = terminalColors({ style: key, shade }, light);
        const { selectionBackground, ...plain } = c;
        expect(Object.keys(plain)).toHaveLength(20);
        for (const v of Object.values(plain)) expect(v, key).toMatch(/^#[0-9a-f]{6}$/);
        expect(selectionBackground).toMatch(/^rgba\(/);
        const [a, b] = [luminance(c.background), luminance(c.foreground)].sort((x, y) => y - x);
        expect((a + 0.05) / (b + 0.05), `${key} ${shade}`).toBeGreaterThan(4);
      }
    }
  });
});

describe('isTerminalStyle', () => {
  it('knows its own', () => {
    expect(isTerminalStyle('app')).toBe(true);
    expect(isTerminalStyle('tokyo-night')).toBe(true);
    expect(isTerminalStyle('toString')).toBe(false);
    expect(isTerminalStyle(3)).toBe(false);
  });
});

describe('fonts', () => {
  it('puts the picked one first', () => {
    expect(terminalFont('', true)).toMatch(/^Menlo,/);
    expect(terminalFont('', false)).toMatch(/^'Cascadia Mono',/);
    expect(terminalFont('MesloLGS NF', true)).toMatch(/^'MesloLGS NF', Menlo,/);
  });
  it('keeps CSS out of a font name', () => {
    expect(cleanFont("  Fira'; } body { x: url(//e)  Code ")).toBe('Fira body x urle Code');
    expect(cleanFont('PT Mono_2.0-β')).toBe('PT Mono_2.0-β');
    expect(cleanFont('x'.repeat(99))).toHaveLength(60);
  });
  it('tells an installed one by its width', () => {
    const width = (f: string) => (f.startsWith("'Hack'") ? 70 : f.endsWith('monospace') ? 70 : f.endsWith('sans-serif') ? 55 : 50);
    expect(hasFont('Hack', width)).toBe(true);
    expect(hasFont('Nope', width)).toBe(false);
  });
});
