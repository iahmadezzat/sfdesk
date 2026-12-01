// Design tokens for both platform skins, ported from the approved mockups.
// One design, two skins: macOS 26 (Liquid Glass) and Windows 11 (Fluent with Mica).

export type Platform = 'mac' | 'windows';
export type ThemeChoice = 'system' | 'light' | 'dark' | 'colorful';
export type Theme = 'light' | 'dark' | 'colorful';
export type AccentKey = 'ocean' | 'grape' | 'sunset' | 'forest' | 'rose' | 'graphite';

export interface Accent {
  name: string;
  fill: string;
  rgb: string;
  text: string;
  textDark: string;
  wall: [string, string, string, string];
}

export const ACCENTS: Record<AccentKey, Accent> = {
  ocean: { name: 'Ocean', fill: '#0a62d0', rgb: '10,98,208', text: '#0a58bd', textDark: '#86b9ff', wall: ['#2f6fe8', '#7b4de0', '#11a3c9', '#101a3d'] },
  grape: { name: 'Grape', fill: '#7338e0', rgb: '115,56,224', text: '#6a2fd6', textDark: '#c6aaff', wall: ['#8b45f0', '#e0479e', '#4f63ea', '#1d1240'] },
  sunset: { name: 'Sunset', fill: '#c2410c', rgb: '194,65,12', text: '#b23c0b', textDark: '#ffae84', wall: ['#f0662a', '#e0457b', '#f2b13a', '#3a1420'] },
  forest: { name: 'Forest', fill: '#047857', rgb: '4,120,87', text: '#05704f', textDark: '#72dbb0', wall: ['#16a36f', '#0f8bb3', '#93c83e', '#0b2a22'] },
  rose: { name: 'Rose', fill: '#be185d', rgb: '190,24,93', text: '#b0175a', textDark: '#ff97c4', wall: ['#e2367f', '#9b45e0', '#f37a5a', '#33101f'] },
  graphite: { name: 'Graphite', fill: '#4b5563', rgb: '75,85,99', text: '#3f4753', textDark: '#c9ced6', wall: ['#64748b', '#334155', '#94a3b8', '#111827'] },
};

export type ToneKey = 'green' | 'amber' | 'orange' | 'red' | 'slate' | 'gray';

/** [background, text, dot] for light and dark. */
export const TONES: Record<ToneKey, { light: [string, string, string]; dark: [string, string, string] }> = {
  green: { light: ['#e3f4e8', '#17663a', '#1f9d55'], dark: ['rgba(52,199,89,0.16)', '#80e3a2', '#34c759'] },
  amber: { light: ['#fff3d1', '#8a5a00', '#d99a00'], dark: ['rgba(255,204,0,0.15)', '#f5d36b', '#ffcc00'] },
  orange: { light: ['#ffe9dc', '#a63a06', '#ea6a1f'], dark: ['rgba(255,149,0,0.17)', '#ffb27a', '#ff9500'] },
  red: { light: ['#fde7e6', '#a8261c', '#e0443a'], dark: ['rgba(255,69,58,0.17)', '#ff9d95', '#ff453a'] },
  slate: { light: ['#e8eef7', '#3a4a63', '#6b7f9e'], dark: ['rgba(142,160,190,0.17)', '#c6d1e3', '#8ea0be'] },
  gray: { light: ['#eeeff1', '#555b66', '#9aa0aa'], dark: ['rgba(255,255,255,0.09)', '#bcbfc7', '#8e9199'] },
};

export function rgba(rgb: string, a: number): string {
  return `rgba(${rgb},${a})`;
}

export type Tokens = Record<string, string>;

export function tokens(platform: Platform, theme: Theme, a: Accent): Tokens {
  const mac = platform === 'mac';
  const dark = theme === 'dark';
  const col = theme === 'colorful';
  const w = a.wall;
  const onGlass = dark || col;
  const t: Tokens = {};
  t.font = mac
    ? "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Helvetica Neue', system-ui, sans-serif"
    : "'Segoe UI Variable Text', 'Segoe UI', system-ui, -apple-system, sans-serif";
  t.mono = mac ? "ui-monospace, 'SF Mono', Menlo, monospace" : "'Cascadia Mono', Consolas, ui-monospace, monospace";

  if (col) t.wall = `radial-gradient(60% 70% at 8% 10%, ${w[0]} 0%, transparent 62%), radial-gradient(55% 65% at 94% 16%, ${w[1]} 0%, transparent 60%), radial-gradient(70% 60% at 55% 108%, ${w[2]} 0%, transparent 62%), ${w[3]}`;
  else if (mac && !dark) t.wall = 'radial-gradient(60% 70% at 12% 18%, #a9c8ff 0%, transparent 60%), radial-gradient(50% 60% at 88% 22%, #ffd2bd 0%, transparent 60%), radial-gradient(60% 60% at 60% 100%, #bfe8d6 0%, transparent 60%), #eef1f6';
  else if (mac) t.wall = 'radial-gradient(60% 70% at 15% 15%, #2a3d72 0%, transparent 60%), radial-gradient(55% 60% at 90% 80%, #4b2a63 0%, transparent 60%), #0c0e14';
  else if (!dark) t.wall = 'radial-gradient(70% 80% at 72% 62%, #9fc1f0 0%, transparent 62%), radial-gradient(50% 50% at 18% 20%, #e3ecf8 0%, transparent 70%), #e6edf7';
  else t.wall = 'radial-gradient(70% 80% at 72% 62%, #17345e 0%, transparent 62%), #090e18';

  t.winRadius = mac ? '22px' : '8px';
  t.winBlur = mac ? 'blur(40px) saturate(170%)' : 'blur(60px) saturate(125%)';
  if (mac) {
    t.winBg = dark ? 'rgba(30,31,36,0.58)' : col ? 'rgba(255,255,255,0.16)' : 'rgba(246,247,250,0.6)';
    t.winBorder = dark ? '1px solid rgba(255,255,255,0.10)' : col ? '1px solid rgba(255,255,255,0.32)' : '1px solid rgba(255,255,255,0.75)';
  } else {
    t.winBg = dark ? 'rgba(32,33,38,0.92)' : col ? `linear-gradient(rgba(0,0,0,0.16), rgba(0,0,0,0.16)), ${rgba(a.rgb, 0.74)}` : 'rgba(238,242,248,0.9)';
    t.winBorder = dark ? '1px solid rgba(255,255,255,0.08)' : col ? '1px solid rgba(255,255,255,0.22)' : '1px solid rgba(0,0,0,0.10)';
  }
  t.winShadow = dark ? '0 30px 80px rgba(0,0,0,0.55), 0 0 0 0.5px rgba(0,0,0,0.6)' : '0 30px 80px rgba(20,30,60,0.28), 0 0 0 0.5px rgba(0,0,0,0.10)';

  t.sideText = onGlass ? '#ffffff' : mac ? '#1d1d1f' : '#1a1a1a';
  t.sideText2 = onGlass ? 'rgba(255,255,255,0.76)' : '#55565e';
  t.sideDivider = onGlass ? 'rgba(255,255,255,0.3)' : 'rgba(0,0,0,0.16)';
  if (mac) {
    t.sidePad = '8px';
    t.sideBg = dark ? 'rgba(255,255,255,0.07)' : col ? 'rgba(12,14,40,0.30)' : 'rgba(255,255,255,0.45)';
    t.sideBorder = dark ? '1px solid rgba(255,255,255,0.14)' : col ? '1px solid rgba(255,255,255,0.30)' : '1px solid rgba(255,255,255,0.8)';
    t.sideShadow = dark ? 'inset 0 1px 0 rgba(255,255,255,0.10), 0 8px 24px rgba(0,0,0,0.30)' : 'inset 0 1px 0 rgba(255,255,255,0.65), 0 8px 24px rgba(30,40,70,0.12)';
    t.sideRadius = '16px';
    t.sideBlur = 'blur(24px) saturate(160%)';
    t.navH = '30px';
    t.navRadius = '9px';
    t.navActiveBg = onGlass ? 'rgba(255,255,255,0.18)' : rgba(a.rgb, 0.14);
    t.navActiveFg = onGlass ? '#ffffff' : a.text;
  } else {
    t.sidePad = '4px';
    t.sideBg = 'transparent';
    t.sideBorder = '0';
    t.sideShadow = 'none';
    t.sideRadius = '0';
    t.sideBlur = 'none';
    t.navH = '36px';
    t.navRadius = '4px';
    t.navActiveBg = onGlass ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.055)';
    t.navActiveFg = t.sideText;
  }
  t.navPill = col ? '#ffffff' : dark ? a.textDark : a.fill;
  t.cliCardBg = onGlass ? 'rgba(255,255,255,0.09)' : 'rgba(255,255,255,0.6)';
  t.cliCardBorder = onGlass ? '1px solid rgba(255,255,255,0.14)' : '1px solid rgba(0,0,0,0.06)';
  t.sideBtnBg = onGlass ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.95)';
  t.sideBtnBorder = onGlass ? '1px solid rgba(255,255,255,0.2)' : '1px solid rgba(0,0,0,0.1)';

  if (mac) {
    t.contentBg = dark ? 'rgba(28,28,32,0.93)' : 'rgba(255,255,255,0.94)';
    t.contentBorder = '0';
    t.contentRadius = '0';
  } else {
    t.contentBg = dark ? 'rgba(54,55,62,0.5)' : 'rgba(255,255,255,0.82)';
    t.contentBorder = dark ? '1px solid rgba(255,255,255,0.07)' : '1px solid rgba(0,0,0,0.07)';
    t.contentRadius = '8px 0 0 0';
  }

  t.text = dark ? '#f2f2f5' : mac ? '#1d1d1f' : '#1b1b1b';
  t.text2 = dark ? 'rgba(235,235,245,0.68)' : '#5b5c64';
  t.divider = dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)';
  t.codeBg = dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.05)';
  t.dashed = dark ? 'rgba(255,255,255,0.3)' : 'rgba(0,0,0,0.25)';
  t.h1 = mac ? '22px' : '24px';
  t.h1w = mac ? '700' : '600';

  t.accent = a.fill;
  t.accentText = dark ? a.textDark : a.text;
  t.chipBg = rgba(a.rgb, dark ? 0.28 : 0.12);
  t.okColor = dark ? '#80e3a2' : '#1a7f45';
  t.danger = dark ? '#ff8a80' : '#b42318';
  t.dangerFill = '#c4291c';

  t.btnRadius = mac ? '999px' : '4px';
  t.fieldRadius = mac ? '8px' : '4px';
  t.searchRadius = mac ? '999px' : '4px';
  t.pillRadius = mac ? '999px' : '4px';
  t.rowRadius = mac ? '10px' : '4px';
  t.cardRadius = mac ? '12px' : '6px';
  t.avatarRadius = mac ? '8px' : '4px';
  t.avatarRadiusLg = mac ? '11px' : '6px';
  if (mac) {
    t.btnBg = dark ? 'rgba(255,255,255,0.10)' : 'rgba(255,255,255,0.85)';
    t.btnBorder = dark ? '1px solid rgba(255,255,255,0.12)' : '1px solid rgba(0,0,0,0.08)';
    t.btnShadow = dark ? 'inset 0 1px 0 rgba(255,255,255,0.08)' : '0 1px 2px rgba(0,0,0,0.06), inset 0 1px 0 rgba(255,255,255,0.9)';
    t.primaryShadow = '0 1px 2px rgba(0,0,0,0.15), inset 0 1px 0 rgba(255,255,255,0.25)';
    t.fieldBg = dark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.045)';
    t.fieldBorder = dark ? '1px solid rgba(255,255,255,0.08)' : '1px solid rgba(0,0,0,0.05)';
    t.fieldUnderline = 'none';
    t.segTrack = dark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.05)';
    t.segPad = '2px';
    t.segRadius = '999px';
    t.segItemRadius = '999px';
  } else {
    t.btnBg = dark ? 'rgba(255,255,255,0.06)' : 'rgba(255,255,255,0.8)';
    t.btnBorder = dark ? '1px solid rgba(255,255,255,0.09)' : '1px solid rgba(0,0,0,0.09)';
    t.btnShadow = dark ? 'none' : 'inset 0 -1px 0 rgba(0,0,0,0.10)';
    t.primaryShadow = 'inset 0 -1px 0 rgba(0,0,0,0.2)';
    t.fieldBg = dark ? 'rgba(255,255,255,0.06)' : 'rgba(255,255,255,0.9)';
    t.fieldBorder = dark ? '1px solid rgba(255,255,255,0.08)' : '1px solid rgba(0,0,0,0.10)';
    t.fieldUnderline = dark ? 'inset 0 -1px 0 rgba(255,255,255,0.55)' : 'inset 0 -1px 0 rgba(0,0,0,0.45)';
    t.segTrack = 'transparent';
    t.segPad = '0';
    t.segRadius = '0';
    t.segItemRadius = '4px';
  }

  t.glassBg = dark ? 'rgba(46,46,52,0.8)' : 'rgba(255,255,255,0.82)';
  t.glassBgStrong = dark ? 'rgba(44,44,50,0.92)' : 'rgba(252,252,253,0.94)';
  t.glassBorder = dark ? '1px solid rgba(255,255,255,0.14)' : mac ? '1px solid rgba(255,255,255,0.9)' : '1px solid rgba(0,0,0,0.08)';
  t.glassShadow = dark
    ? '0 12px 32px rgba(0,0,0,0.45), inset 0 1px 0 rgba(255,255,255,0.08)'
    : '0 12px 32px rgba(20,30,60,0.18), inset 0 1px 0 rgba(255,255,255,0.9), 0 0 0 0.5px rgba(0,0,0,0.08)';
  t.glassRadius = mac ? '999px' : '8px';
  t.popRadius = mac ? '18px' : '8px';
  t.glassBlur = mac ? 'blur(30px) saturate(180%)' : 'blur(30px) saturate(125%)';

  t.bannerRadius = mac ? '12px' : '4px';
  t.bannerBg = dark ? 'rgba(255,204,0,0.10)' : '#fff6d9';
  t.bannerBorder = dark ? '1px solid rgba(255,204,0,0.22)' : '1px solid rgba(180,130,0,0.22)';
  t.bannerIcon = dark ? '#f5d36b' : '#946200';

  if (mac) {
    t.insPad = '8px';
    t.insOuterBg = 'transparent';
    t.insOuterBorder = '0';
    t.insRadius = '16px';
    t.insBg = dark ? 'rgba(40,40,46,0.74)' : 'rgba(255,255,255,0.78)';
    t.insBorder = dark ? '1px solid rgba(255,255,255,0.12)' : '1px solid rgba(255,255,255,0.85)';
    t.insShadow = dark ? 'inset 0 1px 0 rgba(255,255,255,0.08), 0 8px 24px rgba(0,0,0,0.3)' : 'inset 0 1px 0 rgba(255,255,255,0.8), 0 8px 24px rgba(30,40,70,0.12)';
  } else {
    t.insPad = '0';
    // The panel sits inside the content area, which already has this background.
    t.insOuterBg = 'transparent';
    t.insOuterBorder = `1px solid ${t.divider}`;
    t.insRadius = '0';
    t.insBg = 'transparent';
    t.insBorder = '0';
    t.insShadow = 'none';
  }

  t.scrim = mac ? 'rgba(0,0,0,0.22)' : 'rgba(0,0,0,0.38)';
  t.dlgRadius = mac ? '22px' : '8px';
  t.dlgBg = mac ? (dark ? 'rgba(42,42,48,0.9)' : 'rgba(250,250,252,0.92)') : dark ? '#2b2b2f' : '#fbfbfb';
  t.dlgBorder = mac
    ? dark ? '1px solid rgba(255,255,255,0.12)' : '1px solid rgba(255,255,255,0.7)'
    : dark ? '1px solid rgba(255,255,255,0.08)' : '1px solid rgba(0,0,0,0.08)';
  t.dlgShadow = '0 30px 80px rgba(0,0,0,0.35)';
  t.dlgFoot = mac ? 'transparent' : dark ? '#202024' : '#f3f3f3';
  t.dlgFootBorder = mac ? '0' : `1px solid ${t.divider}`;
  // Behind the footer when a tall dialog scrolls under it.
  t.dlgFootSticky = mac ? (dark ? 'rgba(42,42,48,0.985)' : 'rgba(250,250,252,0.985)') : t.dlgFoot;
  t.dlgBtnFlex = mac ? '0 0 auto' : '1 1 0';
  return t;
}

export interface SwitchStyle {
  w: string; h: string; bg: string; border: string; k: string; top: string; left: string; kbg: string; ksh: string;
}

export function switchStyle(t: Tokens, mac: boolean, dark: boolean, on: boolean): SwitchStyle {
  if (mac) {
    return { w: '38px', h: '22px', bg: on ? t.accent : dark ? 'rgba(255,255,255,0.18)' : 'rgba(0,0,0,0.14)', border: '0', k: '18px', top: '2px', left: on ? '18px' : '2px', kbg: '#ffffff', ksh: '0 1px 3px rgba(0,0,0,0.25)' };
  }
  return {
    w: '40px', h: '20px', bg: on ? t.accent : 'transparent',
    border: on ? '0' : `1px solid ${dark ? 'rgba(255,255,255,0.62)' : 'rgba(0,0,0,0.56)'}`,
    k: on ? '14px' : '12px', top: '3px', left: on ? '23px' : '3px',
    kbg: on ? '#ffffff' : dark ? 'rgba(255,255,255,0.8)' : 'rgba(0,0,0,0.62)', ksh: 'none',
  };
}

export function detectPlatform(): Platform {
  const forced = new URLSearchParams(window.location.search).get('platform');
  if (forced === 'mac' || forced === 'windows') return forced;
  return /Mac/i.test(navigator.userAgent) ? 'mac' : 'windows';
}
