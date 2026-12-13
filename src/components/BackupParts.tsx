// Small pieces the Backup page and its Restore page share.

import type { ReactNode } from 'react';
import { useUi } from '../theme/theme';
import { CloseButton } from './ui';

export function DialogTitle({ id, title, sub, onClose }: { id: string; title: string; sub?: ReactNode; onClose: () => void }) {
  const { t } = useUi();
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, padding: '18px 24px 14px' }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <h2 id={id} style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
          {title}
        </h2>
        {sub && <div style={{ marginTop: 4, fontSize: 12.5, lineHeight: 1.45, color: t.text2 }}>{sub}</div>}
      </div>
      <CloseButton onClick={onClose} />
    </div>
  );
}

/** A short list under a heading that opens. */
export function Fold({ title, count, tone, children }: { title: string; count: number; tone?: 'amber' | 'red'; children: ReactNode }) {
  const { t, tone: toneOf } = useUi();
  if (!count) return null;
  return (
    <details style={{ borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, background: t.contentBg }}>
      <summary style={{ padding: '8px 12px', fontSize: 13, fontWeight: 600, cursor: 'pointer', color: tone ? toneOf(tone)[1] : t.text }}>
        {title} ({count.toLocaleString()})
      </summary>
      <div style={{ maxHeight: 240, overflowY: 'auto', padding: '0 12px 10px', display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12.5, lineHeight: 1.45, userSelect: 'text', WebkitUserSelect: 'text' }}>{children}</div>
    </details>
  );
}

export function Problem({ name, children }: { name: string; children: ReactNode }) {
  const { t } = useUi();
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(120px, 200px) minmax(0, 1fr)', gap: 10 }}>
      <strong style={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{name}</strong>
      <span style={{ color: t.text2, overflowWrap: 'anywhere' }}>{children}</span>
    </div>
  );
}
