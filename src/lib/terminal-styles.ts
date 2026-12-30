// How the terminal looks, picked in Settings > Terminal apart from the rest of the app:
// a style (its colors), light or dark, the font and the cursor.

import { codePalette } from './code-themes';

export type TerminalStyleKey = 'app' | 'classic' | 'github' | 'vscode' | 'one' | 'solarized' | 'gruvbox' | 'catppuccin' | 'dracula' | 'monokai' | 'nord' | 'tokyo-night' | 'green' | 'amber';

export interface TerminalLook {
  style: TerminalStyleKey;
  /** Light or dark, or as the app is. Styles that come in one ignore it. */
  shade: 'app' | 'light' | 'dark';
  /** A font by name, '' for the system's usual one. */
  font: string;
  size: number;
  cursor: 'block' | 'bar' | 'underline';
  blink: boolean;
}

export const DEFAULT_LOOK: TerminalLook = { style: 'app', shade: 'app', font: '', size: 13, cursor: 'block', blink: true };

export const SIZES = { min: 9, max: 24 };

const NAMES = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white', 'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'] as const;

export type TerminalColors = { background: string; foreground: string; cursor: string; cursorAccent: string; selectionBackground: string } & Record<(typeof NAMES)[number], string>;

/** `sixteen` are the colors programs pick from: eight, then their bright versions. */
function colors(background: string, foreground: string, selectionBackground: string, sixteen: string): TerminalColors {
  const all = sixteen.split(' ');
  return { background, foreground, cursor: foreground, cursorAccent: background, selectionBackground, ...(Object.fromEntries(NAMES.map((n, i) => [n, all[i] ?? foreground])) as Record<(typeof NAMES)[number], string>) };
}

const GITHUB_LIGHT = '#24292f #cf222e #116329 #7d4e00 #0969da #8250df #1b7c83 #6e7781 #57606a #a40e26 #1a7f37 #9a6700 #218bff #a475f9 #3192aa #8c959f';
const GITHUB_DARK = '#484f58 #ff7b72 #3fb950 #d29922 #58a6ff #bc8cff #39c5cf #b1bac4 #6e7681 #ffa198 #56d364 #e3b341 #79c0ff #d2a8ff #56d4dd #ffffff';
const SOLARIZED = '#073642 #dc322f #859900 #b58900 #268bd2 #d33682 #2aa198 #eee8d5 #002b36 #cb4b16 #586e75 #657b83 #839496 #6c71c4 #93a1a1 #fdf6e3';
const LIGHT_SEL = 'rgba(0, 110, 255, 0.2)';
const DARK_SEL = 'rgba(120, 160, 255, 0.3)';

interface Style {
  name: string;
  light?: TerminalColors;
  dark?: TerminalColors;
}

/** All but 'app', which takes the code colors. */
const STYLES: Record<Exclude<TerminalStyleKey, 'app'>, Style> = {
  classic: {
    name: 'Classic',
    light: colors('#ffffff', '#000000', LIGHT_SEL, '#000000 #c23621 #1c8a1f #8a7a00 #2b3bd6 #b62fb6 #1f8a96 #6b6b6b #595959 #e0321f #1f9e2b #9a8900 #3b4bff #d338d3 #14959c #8c8c8c'),
    dark: colors('#000000', '#e6e6e6', DARK_SEL, '#4d4d4d #ff5f56 #33d17a #e5c454 #6b8cff #e06cde #4fd6e0 #cccccc #808080 #ff8a80 #6be99a #fff08a #93adff #f59af3 #8bf0f5 #ffffff'),
  },
  github: { name: 'GitHub', light: colors('#ffffff', '#1f2328', LIGHT_SEL, GITHUB_LIGHT), dark: colors('#0d1117', '#e6edf3', DARK_SEL, GITHUB_DARK) },
  vscode: {
    name: 'VS Code',
    light: colors('#ffffff', '#333333', LIGHT_SEL, '#000000 #cd3131 #107c10 #949800 #0451a5 #bc05bc #0598bc #555555 #666666 #cd3131 #14ce14 #b5ba00 #0451a5 #bc05bc #0598bc #a5a5a5'),
    dark: colors('#1e1e1e', '#cccccc', DARK_SEL, '#000000 #cd3131 #0dbc79 #e5e510 #2472c8 #bc3fbc #11a8cd #e5e5e5 #666666 #f14c4c #23d18b #f5f543 #3b8eea #d670d6 #29b8db #e5e5e5'),
  },
  one: {
    name: 'One',
    light: colors('#fafafa', '#383a42', LIGHT_SEL, '#383a42 #e45649 #50a14f #c18401 #0184bc #a626a4 #0997b3 #a0a1a7 #4f525d #df6c75 #98c379 #e4c07a #61afef #c577dd #56b5c1 #ffffff'),
    dark: colors('#282c34', '#abb2bf', DARK_SEL, '#3f4451 #e06c75 #98c379 #e5c07b #61afef #c678dd #56b6c2 #dcdfe4 #5c6370 #e06c75 #98c379 #e5c07b #61afef #c678dd #56b6c2 #ffffff'),
  },
  solarized: {
    name: 'Solarized',
    light: colors('#fdf6e3', '#657b83', 'rgba(38, 139, 210, 0.2)', SOLARIZED),
    dark: colors('#002b36', '#839496', 'rgba(38, 139, 210, 0.3)', SOLARIZED),
  },
  gruvbox: {
    name: 'Gruvbox',
    light: colors('#fbf1c7', '#3c3836', 'rgba(69, 133, 136, 0.25)', '#fbf1c7 #cc241d #98971a #d79921 #458588 #b16286 #689d6a #7c6f64 #928374 #9d0006 #79740e #b57614 #076678 #8f3f71 #427b58 #3c3836'),
    dark: colors('#282828', '#ebdbb2', 'rgba(131, 165, 152, 0.3)', '#282828 #cc241d #98971a #d79921 #458588 #b16286 #689d6a #a89984 #928374 #fb4934 #b8bb26 #fabd2f #83a598 #d3869b #8ec07c #ebdbb2'),
  },
  catppuccin: {
    name: 'Catppuccin',
    light: colors('#eff1f5', '#4c4f69', 'rgba(124, 127, 147, 0.3)', '#5c5f77 #d20f39 #40a02b #df8e1d #1e66f5 #ea76cb #179299 #acb0be #6c6f85 #d20f39 #40a02b #df8e1d #1e66f5 #ea76cb #179299 #bcc0cc'),
    dark: colors('#1e1e2e', '#cdd6f4', 'rgba(147, 153, 178, 0.3)', '#45475a #f38ba8 #a6e3a1 #f9e2af #89b4fa #f5c2e7 #94e2d5 #bac2de #585b70 #f38ba8 #a6e3a1 #f9e2af #89b4fa #f5c2e7 #94e2d5 #a6adc8'),
  },
  dracula: { name: 'Dracula', dark: colors('#282a36', '#f8f8f2', 'rgba(98, 114, 164, 0.45)', '#21222c #ff5555 #50fa7b #f1fa8c #bd93f9 #ff79c6 #8be9fd #f8f8f2 #6272a4 #ff6e6e #69ff94 #ffffa5 #d6acff #ff92df #a4ffff #ffffff') },
  monokai: { name: 'Monokai', dark: colors('#272822', '#f8f8f2', 'rgba(117, 113, 94, 0.5)', '#272822 #f92672 #a6e22e #f4bf75 #66d9ef #ae81ff #a1efe4 #f8f8f2 #75715e #f92672 #a6e22e #f4bf75 #66d9ef #ae81ff #a1efe4 #f9f8f5') },
  nord: { name: 'Nord', dark: colors('#2e3440', '#d8dee9', 'rgba(136, 192, 208, 0.25)', '#3b4252 #bf616a #a3be8c #ebcb8b #81a1c1 #b48ead #88c0d0 #e5e9f0 #4c566a #bf616a #a3be8c #ebcb8b #81a1c1 #b48ead #8fbcbb #eceff4') },
  'tokyo-night': { name: 'Tokyo Night', dark: colors('#1a1b26', '#c0caf5', 'rgba(81, 92, 126, 0.45)', '#15161e #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #a9b1d6 #414868 #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #c0caf5') },
  green: { name: 'Green screen', dark: colors('#04140a', '#4dff88', 'rgba(77, 255, 136, 0.25)', '#0b2f18 #ff7a6b #4dff88 #d7ff5e #5ec8ff #c79bff #5effd8 #b8ffd0 #2f7a4a #ff9d91 #8bffb1 #e6ff94 #94dbff #dcc2ff #9affe8 #e9fff0') },
  amber: { name: 'Amber screen', dark: colors('#1a0f00', '#ffb43a', 'rgba(255, 180, 58, 0.25)', '#3a2200 #ff7a4d #c5d94a #ffb43a #7fb8e6 #e69ac0 #7fd6c0 #ffe0ad #8a6020 #ff9d7a #dcec7d #ffd07f #a9d2f2 #f2bdd6 #a9e8d8 #fff3dd') },
};

export const TERMINAL_STYLES: { key: TerminalStyleKey; name: string }[] = [{ key: 'app', name: 'Same as app' }, ...(Object.keys(STYLES) as Exclude<TerminalStyleKey, 'app'>[]).map((key) => ({ key, name: STYLES[key].name }))];

export const isTerminalStyle = (k: unknown): k is TerminalStyleKey => k === 'app' || (typeof k === 'string' && Object.hasOwn(STYLES, k));

/** Only 'dark' for a style that is always dark, null when it comes in both. */
export function onlyShade(style: TerminalStyleKey, codeTheme: string): 'light' | 'dark' | null {
  if (style === 'app') return codePalette(codeTheme, false).dark ? 'dark' : null;
  const s = STYLES[style];
  return s.light && s.dark ? null : s.light ? 'light' : 'dark';
}

/** The terminal's colors for its look, in an app that is light or dark and has these code colors. */
export function terminalColors(look: Pick<TerminalLook, 'style' | 'shade'>, app: { dark: boolean; codeTheme: string }): TerminalColors {
  const dark = look.shade === 'app' ? app.dark : look.shade === 'dark';
  if (look.style !== 'app') {
    const s = STYLES[look.style];
    return ((dark ? s.dark : s.light) ?? s.dark ?? s.light)!;
  }
  // The background and text of the code editors, with GitHub's sixteen.
  const pal = codePalette(app.codeTheme, dark);
  return colors(pal.bg ?? (pal.dark ? '#1b1c20' : '#ffffff'), pal.fg ?? (pal.dark ? '#e6e7ea' : '#1f2328'), pal.selection, pal.dark ? GITHUB_DARK : GITHUB_LIGHT);
}

/** Fonts made for terminals that people often have. Settings lists the installed ones. */
export const COMMON_FONTS = ['SF Mono', 'Menlo', 'Monaco', 'Cascadia Mono', 'Cascadia Code', 'Consolas', 'JetBrains Mono', 'JetBrainsMono Nerd Font', 'MesloLGS NF', 'Hack', 'Hack Nerd Font', 'Fira Code', 'FiraCode Nerd Font', 'Source Code Pro', 'IBM Plex Mono', 'Ubuntu Mono', 'DejaVu Sans Mono', 'Courier New'];

/** A font name as the settings file may hold it: words, with no quotes or other CSS. */
export const cleanFont = (name: string) =>
  name
    .replace(/[^\p{L}\p{N} ._-]/gu, '')
    .replace(/ +/g, ' ')
    .trim()
    .slice(0, 60);

/** The font list for CSS. Menlo comes first on a Mac: its lines and corners join up, so sf's tables have no gaps. */
export function terminalFont(font: string, mac: boolean): string {
  const usual = mac ? "Menlo, 'SF Mono', Monaco, monospace" : "'Cascadia Mono', Consolas, 'DejaVu Sans Mono', monospace";
  const name = cleanFont(font);
  return name ? `'${name}', ${usual}` : usual;
}

/** Whether a font is installed: text in it has another width than in what stands in for a missing one. */
export function hasFont(name: string, width: (font: string) => number): boolean {
  return ['monospace', 'serif', 'sans-serif'].some((base) => width(`'${cleanFont(name)}', ${base}`) !== width(base));
}
