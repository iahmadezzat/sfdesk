// The active org's object names and object descriptions, loaded when an editor's
// autocomplete asks for them and kept for the session.

import { useEffect, useState } from 'react';
import type { ObjectInfo } from '../lib/soql';
import type { DescribeLookup } from '../lib/soql-complete';
import type { Org } from '../lib/types';
import { useStore } from '../state/store';

type Load<T> = { state: 'loading' } | { state: 'ready'; value: T } | { state: 'error' };

const lower = (s: string) => s.toLowerCase();

export function useSchema(org: Org | null, enabled: boolean) {
  const { act } = useStore();
  const [objects, setObjects] = useState<Record<string, Load<string[]>>>({});
  const [describes, setDescribes] = useState<Record<string, Load<ObjectInfo>>>({});

  useEffect(() => {
    if (!enabled || !org || objects[org.username]) return;
    const key = org.username;
    setObjects((p) => ({ ...p, [key]: { state: 'loading' } }));
    act
      .listObjects(org)
      .then((list) => setObjects((p) => ({ ...p, [key]: { state: 'ready', value: [...list].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })) } })))
      .catch(() => setObjects((p) => ({ ...p, [key]: { state: 'error' } })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, org?.username]);

  const list = org ? objects[org.username] : undefined;
  const names = list?.state === 'ready' ? list.value : [];
  const descKey = (name: string) => `${org?.username}|${lower(name)}`;

  const lookup: DescribeLookup = (name) => {
    const d = describes[descKey(name)];
    if (!d) return undefined;
    return d.state === 'ready' ? d.value : d.state;
  };

  /** Describes the objects the autocomplete needs, when the org has them. */
  const need = (wanted: string[]) => {
    if (!org) return;
    for (const n of wanted) {
      const key = descKey(n);
      // Only names the org has, so a half-typed name doesn't run a failing command.
      if (describes[key] || (list?.state === 'ready' && !names.some((x) => lower(x) === lower(n)))) continue;
      setDescribes((p) => ({ ...p, [key]: { state: 'loading' } }));
      act
        .describeObject(org, n, false)
        .then((info) => setDescribes((p) => ({ ...p, [key]: { state: 'ready', value: info } })))
        .catch(() => setDescribes((p) => ({ ...p, [key]: { state: 'error' } })));
    }
  };

  return { names, lookup, need, failed: list?.state === 'error' };
}
