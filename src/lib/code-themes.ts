// Colors for the code editors (Query, Anonymous Apex, GraphQL, export queries and
// Apex files): well-known editor themes. Most come in light and dark and follow
// the app's appearance; Dracula, Monokai, Nord and Tokyo Night are dark only.

/** What each kind of word in the code is colored. */
export interface CodeColors {
  comment: string;
  string: string;
  number: string;
  keyword: string;
  type: string;
  func: string;
  annotation: string;
  /** true, false, null, date literals and CONSTANTS. */
  constant: string;
  /** Bind variables in SOQL (:name) and GraphQL variables ($name). */
  variable: string;
}

/** A theme in one appearance. `bg` and `fg` null: the app's own editor colors. */
export interface CodePalette extends CodeColors {
  bg: string | null;
  fg: string | null;
  /** Line numbers and the placeholder. */
  gutter: string;
  /** Selected text's background. See-through: the colored text shows under it. */
  selection: string;
  dark: boolean;
}

export type CodeThemeKey = 'sfdesk' | 'vscode' | 'github' | 'one' | 'xcode' | 'solarized' | 'dracula' | 'monokai' | 'nord' | 'tokyo-night';

interface Theme {
  name: string;
  light?: CodePalette;
  dark: CodePalette;
}

const LIGHT_SEL = 'rgba(0, 110, 255, 0.2)';
const DARK_SEL = 'rgba(120, 160, 255, 0.3)';

const p = (dark: boolean, bg: string | null, fg: string | null, gutter: string, c: CodeColors, selection = dark ? DARK_SEL : LIGHT_SEL): CodePalette => ({ bg, fg, gutter, selection, dark, ...c });

const GITHUB_LIGHT: CodeColors = { comment: '#59636e', string: '#0a3069', number: '#0550ae', keyword: '#cf222e', type: '#953800', func: '#8250df', annotation: '#8250df', constant: '#0550ae', variable: '#953800' };
const GITHUB_DARK: CodeColors = { comment: '#8b949e', string: '#a5d6ff', number: '#79c0ff', keyword: '#ff7b72', type: '#ffa657', func: '#d2a8ff', annotation: '#d2a8ff', constant: '#79c0ff', variable: '#ffa657' };

export const CODE_THEMES: Record<CodeThemeKey, Theme> = {
  sfdesk: {
    name: 'sfDesk',
    light: p(false, null, null, '#8c959f', GITHUB_LIGHT),
    dark: p(true, null, null, '#6e7681', GITHUB_DARK),
  },
  vscode: {
    name: 'Visual Studio Code',
    light: p(false, '#ffffff', '#000000', '#237893', { comment: '#008000', string: '#a31515', number: '#098658', keyword: '#0000ff', type: '#267f99', func: '#795e26', annotation: '#795e26', constant: '#0000ff', variable: '#001080' }),
    dark: p(true, '#1e1e1e', '#d4d4d4', '#858585', { comment: '#6a9955', string: '#ce9178', number: '#b5cea8', keyword: '#569cd6', type: '#4ec9b0', func: '#dcdcaa', annotation: '#dcdcaa', constant: '#569cd6', variable: '#9cdcfe' }),
  },
  github: {
    name: 'GitHub',
    light: p(false, '#ffffff', '#1f2328', '#8c959f', GITHUB_LIGHT),
    dark: p(true, '#0d1117', '#e6edf3', '#6e7681', GITHUB_DARK),
  },
  one: {
    name: 'One Light and One Dark',
    light: p(false, '#fafafa', '#383a42', '#9d9d9f', { comment: '#a0a1a7', string: '#50a14f', number: '#986801', keyword: '#a626a4', type: '#c18401', func: '#4078f2', annotation: '#4078f2', constant: '#986801', variable: '#e45649' }),
    dark: p(true, '#282c34', '#abb2bf', '#636d83', { comment: '#7f848e', string: '#98c379', number: '#d19a66', keyword: '#c678dd', type: '#e5c07b', func: '#61afef', annotation: '#61afef', constant: '#d19a66', variable: '#e06c75' }),
  },
  xcode: {
    name: 'Xcode',
    light: p(false, '#ffffff', '#000000', '#a6a6a6', { comment: '#5d6c79', string: '#c41a16', number: '#1c00cf', keyword: '#9b2393', type: '#3900a0', func: '#326d74', annotation: '#643820', constant: '#9b2393', variable: '#0f68a0' }),
    dark: p(true, '#1f1f24', '#dfdfe0', '#747478', { comment: '#7f8c98', string: '#fc6a5d', number: '#d0bf69', keyword: '#fc5fa3', type: '#d0a8ff', func: '#67b7a4', annotation: '#fd8f3f', constant: '#fc5fa3', variable: '#41a1c0' }),
  },
  solarized: {
    name: 'Solarized',
    light: p(false, '#fdf6e3', '#586e75', '#93a1a1', { comment: '#93a1a1', string: '#2aa198', number: '#d33682', keyword: '#859900', type: '#b58900', func: '#268bd2', annotation: '#6c71c4', constant: '#cb4b16', variable: '#cb4b16' }, 'rgba(38, 139, 210, 0.2)'),
    dark: p(true, '#002b36', '#93a1a1', '#586e75', { comment: '#657b83', string: '#2aa198', number: '#d33682', keyword: '#859900', type: '#b58900', func: '#268bd2', annotation: '#6c71c4', constant: '#cb4b16', variable: '#cb4b16' }, 'rgba(38, 139, 210, 0.3)'),
  },
  dracula: {
    name: 'Dracula',
    dark: p(true, '#282a36', '#f8f8f2', '#6272a4', { comment: '#6272a4', string: '#f1fa8c', number: '#bd93f9', keyword: '#ff79c6', type: '#8be9fd', func: '#50fa7b', annotation: '#50fa7b', constant: '#bd93f9', variable: '#ffb86c' }, 'rgba(98, 114, 164, 0.45)'),
  },
  monokai: {
    name: 'Monokai',
    dark: p(true, '#272822', '#f8f8f2', '#90908a', { comment: '#88846f', string: '#e6db74', number: '#ae81ff', keyword: '#f92672', type: '#66d9ef', func: '#a6e22e', annotation: '#a6e22e', constant: '#ae81ff', variable: '#fd971f' }, 'rgba(73, 72, 62, 0.75)'),
  },
  nord: {
    name: 'Nord',
    dark: p(true, '#2e3440', '#d8dee9', '#616e88', { comment: '#616e88', string: '#a3be8c', number: '#b48ead', keyword: '#81a1c1', type: '#8fbcbb', func: '#88c0d0', annotation: '#d08770', constant: '#81a1c1', variable: '#ebcb8b' }, 'rgba(67, 76, 94, 0.8)'),
  },
  'tokyo-night': {
    name: 'Tokyo Night',
    dark: p(true, '#1a1b26', '#c0caf5', '#565f89', { comment: '#565f89', string: '#9ece6a', number: '#ff9e64', keyword: '#bb9af7', type: '#2ac3de', func: '#7aa2f7', annotation: '#e0af68', constant: '#ff9e64', variable: '#e0af68' }, 'rgba(81, 92, 126, 0.45)'),
  },
};

export const CODE_THEME_KEYS = Object.keys(CODE_THEMES) as CodeThemeKey[];

export const isCodeTheme = (k: unknown): k is CodeThemeKey => typeof k === 'string' && Object.hasOwn(CODE_THEMES, k);

/** The palette for a theme in the app's appearance. Dark-only themes stay dark. */
export function codePalette(key: string, dark: boolean): CodePalette {
  const theme = CODE_THEMES[isCodeTheme(key) ? key : 'sfdesk'];
  return dark || !theme.light ? theme.dark : theme.light;
}

/** "Follows Light and Dark", or "Dark", for the list in Settings. */
export const codeThemeLabel = (key: CodeThemeKey) => (CODE_THEMES[key].light ? CODE_THEMES[key].name : `${CODE_THEMES[key].name} (dark)`);

/** CSS variables for the highlighted text (see .od-hl in styles.css). */
export function codeVars(pal: CodePalette): Record<string, string> {
  return {
    '--hl-c': pal.comment,
    '--hl-s': pal.string,
    '--hl-n': pal.number,
    '--hl-k': pal.keyword,
    '--hl-t': pal.type,
    '--hl-f': pal.func,
    '--hl-a': pal.annotation,
    '--hl-b': pal.constant,
    '--hl-v': pal.variable,
    '--hl-sel': pal.selection,
    '--hl-ph': pal.gutter,
  };
}
