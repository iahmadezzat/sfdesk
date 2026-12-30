// Settings > Terminal: how the terminal looks, apart from the rest of the app.

import { Minus, Plus } from 'lucide-react';
import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { COMMON_FONTS, DEFAULT_LOOK, SIZES, TERMINAL_STYLES, cleanFont, hasFont, onlyShade, terminalColors, terminalFont, type TerminalLook } from '../lib/terminal-styles';
import { useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { Select } from './Panels';
import { SecondaryButton, Switch } from './ui';

/** The width of text in a font, to tell installed fonts from missing ones. */
function measure(): (font: string) => number {
  const ctx = document.createElement('canvas').getContext('2d');
  return (font) => {
    if (!ctx) return 0;
    ctx.font = `72px ${font}`;
    return ctx.measureText('mmMwWil10O@').width;
  };
}

const OTHER = '\n';

export function TerminalSettings() {
  const { s, act } = useStore();
  const { t, seg, dark, mac } = useUi();
  const look = s.settings.terminal;
  const change = (patch: Partial<TerminalLook>) => act.updateSettings({ terminal: { ...look, ...patch } });
  const app = { dark, codeTheme: s.settings.codeTheme };
  const only = onlyShade(look.style, app.codeTheme);
  const width = useMemo(measure, []);
  const fonts = useMemo(() => COMMON_FONTS.filter((f) => hasFont(f, width)), [width]);
  const [naming, setNaming] = useState(false);
  const now = terminalColors(look, app);
  const custom = (Object.keys(DEFAULT_LOOK) as (keyof TerminalLook)[]).some((k) => look[k] !== DEFAULT_LOOK[k]);

  const segGroup: CSSProperties = { display: 'flex', gap: 2, padding: t.segPad, borderRadius: t.segRadius, background: t.segTrack };
  const choice = <V extends string>(label: string, value: V, options: { value: V; label: string; off?: boolean }[], onPick: (v: V) => void) => (
    <div role="group" aria-label={label} style={segGroup}>
      {options.map((o) => (
        <button key={o.value} type="button" disabled={o.off} aria-pressed={o.value === value} onClick={() => onPick(o.value)} style={{ height: 26, padding: '0 10px', border: 0, borderRadius: t.segItemRadius, fontSize: 12.5, whiteSpace: 'nowrap', ...seg(o.value === value), opacity: o.off ? 0.45 : 1 }}>
          {o.label}
        </button>
      ))}
    </div>
  );
  const row = (label: string, children: ReactNode) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 32 }}>
      <span style={{ flex: '1 0 auto', fontSize: 13 }}>{label}</span>
      {children}
    </div>
  );
  const step = (by: 1 | -1) => {
    const size = look.size + by;
    const Icon = by > 0 ? Plus : Minus;
    return (
      <button type="button" className="od-act" aria-label={by > 0 ? 'Bigger text' : 'Smaller text'} disabled={size < SIZES.min || size > SIZES.max} onClick={() => change({ size })} style={{ width: 28, height: 26, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 0, borderRadius: t.segItemRadius, background: 'transparent', color: t.text }}>
        <Icon size={14} strokeWidth={2.2} aria-hidden />
      </button>
    );
  };
  const nameFont = (typed: string) => {
    setNaming(false);
    const font = cleanFont(typed);
    if (font) change({ font });
  };

  return (
    <>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <span id="od-set-term" style={{ fontSize: 12, fontWeight: 600, color: t.text2 }}>
          Style
        </span>
        <div role="group" aria-labelledby="od-set-term" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 6, padding: 2 }}>
          {TERMINAL_STYLES.map(({ key, name }) => {
            const on = key === look.style;
            const c = terminalColors({ style: key, shade: look.shade }, app);
            return (
              <button
                key={key}
                type="button"
                aria-pressed={on}
                onClick={() => change({ style: key })}
                style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0, padding: '6px 8px 7px', border: 0, borderRadius: t.fieldRadius, background: c.background, color: c.foreground, boxShadow: on ? `0 0 0 2px ${t.accent}` : `0 0 0 1px ${t.divider}`, textAlign: 'left' }}
              >
                <span style={{ fontSize: 11.5, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{name}</span>
                <span aria-hidden style={{ display: 'flex', gap: 4 }}>
                  {[c.red, c.yellow, c.green, c.cyan, c.blue, c.magenta].map((color, i) => (
                    <span key={i} style={{ width: 8, height: 8, borderRadius: '50%', background: color }} />
                  ))}
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {row(
          'Light or dark',
          choice(
            'Light or dark',
            only ?? look.shade,
            [
              { value: 'app', label: 'Like the app', off: !!only },
              { value: 'light', label: 'Light', off: only === 'dark' },
              { value: 'dark', label: 'Dark', off: only === 'light' },
            ],
            (shade) => !only && change({ shade }),
          ),
        )}
        {row(
          'Font',
          naming ? (
            <input
              autoFocus
              aria-label="Font name"
              placeholder="Font name"
              defaultValue={look.font}
              spellCheck={false}
              autoComplete="off"
              onBlur={(e) => nameFont(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') nameFont(e.currentTarget.value);
                else if (e.key === 'Escape') {
                  e.stopPropagation();
                  setNaming(false);
                }
              }}
              style={{ width: 190, height: 28, boxSizing: 'border-box', padding: '0 10px', borderRadius: t.btnRadius, border: t.fieldBorder, background: t.fieldBg, color: t.text, fontSize: 12.5 }}
            />
          ) : (
            <Select
              label="Font"
              value={look.font}
              width={190}
              plain
              options={[{ value: '', label: mac ? 'Usual (Menlo)' : 'Usual (Cascadia Mono)' }, ...[...new Set([...fonts, ...(look.font ? [look.font] : [])])].map((f) => ({ value: f, label: f })), { value: OTHER, label: 'Another font…' }]}
              onChange={(font) => (font === OTHER ? setNaming(true) : change({ font }))}
            />
          ),
        )}
        {look.font && !naming && !hasFont(look.font, width) && <span style={{ fontSize: 11.5, lineHeight: 1.4, color: t.text2 }}>{`${look.font} isn't installed on this computer, so the usual font shows.`}</span>}
        {row(
          'Text size',
          <div role="group" aria-label="Text size" style={{ ...segGroup, alignItems: 'center' }}>
            {step(-1)}
            <span aria-live="polite" style={{ minWidth: 26, textAlign: 'center', fontSize: 12.5, fontVariantNumeric: 'tabular-nums' }}>
              {look.size}
            </span>
            {step(1)}
          </div>,
        )}
        {row(
          'Cursor',
          choice(
            'Cursor',
            look.cursor,
            [
              { value: 'block', label: 'Block' },
              { value: 'bar', label: 'Bar' },
              { value: 'underline', label: 'Underline' },
            ],
            (cursor) => change({ cursor }),
          ),
        )}
        <Switch on={look.blink} onClick={() => change({ blink: !look.blink })} title="Blinking cursor" />
      </div>
      {/* As tall as the biggest text needs, so the buttons above stay under the pointer. */}
      <div aria-hidden style={{ display: 'flex', alignItems: 'center', height: 62, padding: '8px 10px', overflow: 'hidden', borderRadius: t.fieldRadius, border: `1px solid ${t.divider}`, background: now.background, color: now.foreground }}>
        <pre style={{ margin: 0, fontFamily: terminalFont(look.font, mac), fontSize: look.size, lineHeight: 1.25, whiteSpace: 'pre' }}>
          {mac ? (
            <>
              <span style={{ color: now.green }}>~</span> <span style={{ color: now.blue }}>dreamhouse</span> % sf org list
            </>
          ) : (
            <>
              PS <span style={{ color: now.blue }}>dreamhouse</span>&gt; <span style={{ color: now.yellow }}>sf</span> org list
            </>
          )}
          {'\n'}
          <span style={{ color: now.green }}>✔</span> acme-prod <span style={{ color: now.yellow }}>acme-uat</span>
        </pre>
      </div>
      {/* Always there, so the panel doesn't move under the pointer when a style is picked. */}
      <SecondaryButton disabled={!custom} onClick={() => change(DEFAULT_LOOK)} style={{ alignSelf: 'flex-start', height: 28, padding: '0 12px', fontSize: 12.5 }}>
        Back to the usual look
      </SecondaryButton>
    </>
  );
}
