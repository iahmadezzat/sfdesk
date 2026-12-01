import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { ACCENTS, TONES, rgba, switchStyle, tokens, type Accent, type AccentKey, type Platform, type Theme, type ThemeChoice, type Tokens } from './tokens';
import type { ToneKey } from '../lib/orgs';

export interface Ui {
  t: Tokens;
  a: Accent;
  platform: Platform;
  mac: boolean;
  dark: boolean;
  theme: Theme;
  tone(key: ToneKey): [string, string, string];
  /** Segmented control item colours. */
  seg(on: boolean): { background: string; color: string; boxShadow: string; fontWeight: number };
  /** Choice cards (radio-like). */
  choice(on: boolean): { border: string; background: string; radioBorder: string; radioDot: string };
  selBg: string;
  inspBg: string;
  inspRing: string;
  switchStyle(on: boolean): ReturnType<typeof switchStyle>;
}

export function makeUi(platform: Platform, theme: Theme, accentKey: AccentKey): Ui {
  const a = ACCENTS[accentKey] ?? ACCENTS.ocean;
  const mac = platform === 'mac';
  const dark = theme === 'dark';
  const t = tokens(platform, theme, a);
  return {
    t,
    a,
    platform,
    mac,
    dark,
    theme,
    tone: (key) => TONES[key][dark ? 'dark' : 'light'],
    seg(on) {
      if (mac) {
        return {
          background: on ? (dark ? 'rgba(255,255,255,0.16)' : '#ffffff') : 'transparent',
          color: on ? t.text : t.text2,
          boxShadow: on ? '0 1px 2px rgba(0,0,0,0.14)' : 'none',
          fontWeight: on ? 600 : 500,
        };
      }
      return { background: on ? rgba(a.rgb, dark ? 0.26 : 0.12) : 'transparent', color: on ? t.accentText : t.text2, boxShadow: 'none', fontWeight: on ? 600 : 500 };
    },
    choice(on) {
      return {
        border: on ? `2px solid ${t.accent}` : `1px solid ${t.divider}`,
        background: on ? rgba(a.rgb, dark ? 0.14 : 0.06) : 'transparent',
        radioBorder: on ? `5px solid ${t.accent}` : `1.5px solid ${dark ? 'rgba(255,255,255,0.5)' : 'rgba(0,0,0,0.4)'}`,
        radioDot: on ? '#ffffff' : 'transparent',
      };
    },
    selBg: rgba(a.rgb, dark ? 0.24 : 0.1),
    inspBg: dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.035)',
    // A whole pixel, so all four edges draw the same on any screen.
    inspRing: `inset 0 0 0 1px ${rgba(a.rgb, dark ? 0.8 : 0.6)}`,
    switchStyle: (on) => switchStyle(t, mac, dark, on),
  };
}

const UiContext = createContext<Ui | null>(null);

export function UiProvider({ value, children }: { value: Ui; children: ReactNode }) {
  return <UiContext.Provider value={value}>{children}</UiContext.Provider>;
}

export function useUi(): Ui {
  const ui = useContext(UiContext);
  if (!ui) throw new Error('useUi outside UiProvider');
  return ui;
}

/** Follows the system light/dark setting when the theme is "Match system". */
export function useResolvedTheme(choice: ThemeChoice): Theme {
  const [systemDark, setSystemDark] = useState(() => !!darkQuery()?.matches);
  useEffect(() => {
    const query = darkQuery();
    if (!query) return;
    const on = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    query.addEventListener('change', on);
    return () => query.removeEventListener('change', on);
  }, []);
  if (choice === 'system') return systemDark ? 'dark' : 'light';
  return choice;
}

function darkQuery(): MediaQueryList | null {
  return typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
}
