// The menu a right-click on a connection opens: on the active connection in the sidebar
// or its rail, or on any row of the active connection picker or the Connections page. It
// opens the org in the browser (home, Setup or a private window), copies its login link or
// username, shows its details, changes the active connection and deletes a scratch org.

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { menuSpot } from '../lib/menu';
import { openOrgShortcut, openPickedShortcut } from '../lib/palette';
import { isLiveScratch, type OpenPage } from '../lib/orgs';
import type { Org } from '../lib/types';
import { useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { useCopy } from './Page';

type Item = { label: string; keys?: string; aria?: string; disabled?: boolean; danger?: boolean; run: () => void } | 'separator';

/**
 * `from`: where it opened. On the active connection's card in the sidebar, its last item
 * opens the picker. On a row, of the picker or of the Connections page, it makes that
 * connection the active one instead. Opening the org from the picker closes the picker
 * too, as the row's ↗ button does.
 */
export function ConnectionMenu({ org, x, y, onClose, from = 'card' }: { org: Org; x: number; y: number; onClose: (refocus: boolean) => void; from?: 'card' | 'picker' | 'page' }) {
  const { s, act } = useStore();
  const { t, mac } = useUi();
  const copy = useCopy();
  const menu = useRef<HTMLDivElement | null>(null);
  const [spot, setSpot] = useState<{ left: number; top: number } | null>(null);
  const expired = org.status === 'expired';
  const isActive = s.settings.activeUsername === org.username;

  // Placed once its size is known, so it never runs off the window.
  useLayoutEffect(() => {
    const el = menu.current;
    if (!el) return;
    setSpot(menuSpot(x, y, el.offsetWidth, el.offsetHeight, window.innerWidth, window.innerHeight));
  }, [x, y]);

  // The first item takes the focus once the menu is placed (a hidden one can't).
  const placed = spot !== null;
  useEffect(() => {
    if (placed) menu.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [placed]);

  useEffect(() => {
    // A click elsewhere, the window losing focus or changing size closes it, and so does
    // Escape, wherever the focus is.
    const onDown = (e: MouseEvent) => !menu.current?.contains(e.target as Node) && onClose(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      onClose(true);
    };
    const onLeave = () => onClose(false);
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', onLeave);
    window.addEventListener('resize', onLeave);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', onLeave);
      window.removeEventListener('resize', onLeave);
    };
  }, [onClose]);

  const open = (page?: OpenPage, priv?: boolean) => {
    if (from === 'picker') act.set({ pop: null });
    act.openOrg(org, page, priv);
  };
  // In the picker the open key is the one that opens its highlighted row, which the right-click
  // moved here. Elsewhere it's the active connection's, so the page's other rows have none.
  const openKeys =
    from === 'picker'
      ? { keys: openPickedShortcut(mac), aria: mac ? 'Meta+Enter' : 'Control+Enter' }
      : isActive
        ? { keys: openOrgShortcut(mac), aria: mac ? 'Shift+Meta+O' : 'Control+Shift+O' }
        : {};
  const change: Item[] =
    from === 'card'
      ? [{ label: 'Change connection…', run: () => act.set({ pop: 'picker' }) }]
      : isActive
        ? []
        : [{ label: 'Make active', disabled: expired, run: () => act.setActive(org.username) }];

  const items: Item[] = [
    { label: 'Open in browser', ...openKeys, disabled: expired, run: () => open() },
    { label: 'Open Setup', disabled: expired, run: () => open('setup') },
    { label: 'Open in a private window', disabled: expired, run: () => open(undefined, true) },
    'separator',
    { label: 'Copy login link', disabled: expired, run: () => act.copyLoginLink(org) },
    { label: 'Copy username', run: () => copy(org.username, 'the username') },
    {
      label: 'Connection details',
      run: () => {
        // On the page itself the row is already showing, so its filter and search stay.
        if (from === 'page') return act.set({ inspect: org.username, aliasDraft: null });
        act.showView('connections');
        act.set({ filter: 'all', query: '', inspect: org.username, aliasDraft: null });
      },
    },
    ...change,
    ...(isLiveScratch(org) ? (['separator', { label: 'Delete scratch org…', danger: true, run: () => act.askDeleteScratch([org.username]) }] satisfies Item[]) : []),
  ];

  return createPortal(
    <div
      ref={menu}
      role="menu"
      aria-label={`${org.name} options`}
      onContextMenu={(e) => e.preventDefault()}
      // A press in the menu stays in it: the open popover (the picker, when the menu came
      // from one of its rows) would otherwise take it for a click outside and close.
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        const list = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
        const i = list.indexOf(document.activeElement as HTMLButtonElement);
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          list[(i + (e.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length]?.focus();
        } else if (e.key === 'Home' || e.key === 'End') {
          e.preventDefault();
          list[e.key === 'Home' ? 0 : list.length - 1]?.focus();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onClose(true);
        } else if (e.key === 'Tab') {
          e.preventDefault();
          onClose(true);
        }
      }}
      style={{
        position: 'fixed',
        zIndex: 20,
        left: spot?.left ?? x,
        top: spot?.top ?? y,
        visibility: spot ? 'visible' : 'hidden',
        minWidth: 228,
        padding: 4,
        boxSizing: 'border-box',
        borderRadius: t.fieldRadius,
        background: t.glassBgStrong,
        border: t.glassBorder,
        boxShadow: t.glassShadow,
        backdropFilter: t.glassBlur,
        WebkitBackdropFilter: t.glassBlur,
        color: t.text,
        animation: 'od-in 0.12s ease-out',
      }}
    >
      {items.map((it, i) =>
        it === 'separator' ? (
          <div key={i} role="separator" style={{ height: 1, margin: '4px 6px', background: t.divider }} />
        ) : (
          <button
            key={i}
            type="button"
            role="menuitem"
            className="od-act"
            aria-keyshortcuts={it.aria}
            disabled={it.disabled}
            onClick={() => {
              // "Change connection…" moves the focus to the picker's search box itself, and
              // "Delete scratch org…" to its dialog.
              onClose(!it.label.endsWith('…'));
              it.run();
            }}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 18,
              width: '100%',
              height: 28,
              padding: '0 10px',
              border: 0,
              borderRadius: 6,
              background: 'transparent',
              color: it.danger ? t.danger : t.text,
              fontSize: 13,
              textAlign: 'left',
              whiteSpace: 'nowrap',
              opacity: it.disabled ? 0.45 : 1,
            }}
          >
            <span>{it.label}</span>
            {it.keys && (
              <span aria-hidden style={{ color: t.text2, fontSize: 12 }}>
                {it.keys}
              </span>
            )}
          </button>
        ),
      )}
    </div>,
    document.body,
  );
}
