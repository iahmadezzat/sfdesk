// Editing one Apex class or trigger from the project, on the Deploy & Retrieve
// page. Save writes the file; Save and deploy also sends it, and only it, to the
// org through the usual deploy dialog (tests, validate only, production check).

import { FileCode2, X } from 'lucide-react';
import { useState } from 'react';
import { completeApex, opensApexSuggestions } from '../lib/apex-complete';
import { getBackend } from '../lib/backend';
import type { Org } from '../lib/types';
import { useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { CodeEditor } from './CodeEditor';
import { Note } from './Dialogs';
import { RunError } from './Page';
import { Badge } from './Panels';
import { IconButton, PrimaryButton, SecondaryButton, Spinner } from './ui';
import { useSchema } from './useSchema';

export type EditableKind = 'ApexClass' | 'ApexTrigger';
export const EDITABLE: readonly string[] = ['ApexClass', 'ApexTrigger'];

/** A file open to edit: `base` is the file as read, `text` the edited text. */
export interface OpenFile {
  kind: EditableKind;
  name: string;
  /** Inside the project, like force-app/main/default/classes/Foo.cls. */
  path: string;
  base: string;
  text: string;
}

/** Text as a text box holds it: \n line breaks only. The core puts the file's own back. */
export const asTyped = (s: string) => s.replace(/\r\n?/g, '\n');

export const isDirty = (f: OpenFile) => f.text !== asTyped(f.base);

export const fileName = (f: OpenFile) => f.path.split('/').pop() ?? f.name;

export function EditPanel({
  org,
  project,
  file,
  onChange,
  onRead,
  onDeploy,
  onClose,
  canDeploy,
}: {
  org: Org;
  project: string;
  file: OpenFile;
  onChange: (text: string) => void;
  /** The file's text on disk now: after a save, or to drop the edits. Keeps the edits when `keep`. */
  onRead: (disk: string, keep: boolean) => void;
  onDeploy: () => void;
  onClose: () => void;
  /** Why Save and deploy can't run now, or null. */
  canDeploy: string | null;
}) {
  const { t } = useUi();
  const { act } = useStore();
  const schema = useSchema(org, true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  /** The file's text on disk when it changed since it was opened. */
  const [conflict, setConflict] = useState<string | null>(null);
  const dirty = isDirty(file);
  const what = file.kind === 'ApexTrigger' ? 'trigger' : 'class';

  const save = async (): Promise<boolean> => {
    setSaving(true);
    setError(null);
    try {
      const b = await getBackend();
      const r = await b.deploySourceSave(project, file.path, file.text, file.base);
      if (r.changed) {
        setConflict(r.text);
        return false;
      }
      setConflict(null);
      onRead(r.text, false);
      act.toast(`Saved ${fileName(file)}`);
      return true;
    } catch (e) {
      setError(e);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const saveAndDeploy = async () => {
    if (dirty && !(await save())) return;
    onDeploy();
  };

  return (
    <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', gap: 10, padding: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
        <FileCode2 size={17} strokeWidth={1.8} aria-hidden style={{ flex: '0 0 auto', color: t.accentText }} />
        <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <strong style={{ fontSize: 14, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{fileName(file)}</strong>
            {dirty && (
              <Badge tone="amber" title="Save writes it to the file">
                Not saved
              </Badge>
            )}
          </span>
          <span title={file.path} style={{ fontFamily: t.mono, fontSize: 11.5, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {file.path}
          </span>
        </span>
        <IconButton label={`Close ${fileName(file)}`} onClick={onClose} style={{ width: 28, height: 28 }}>
          <X size={15} strokeWidth={2} />
        </IconButton>
      </div>
      {conflict !== null && (
        <Note>
          <span style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <span>
              <strong>{fileName(file)} changed on disk since you opened it,</strong> in another editor or by a retrieve. Nothing was saved.
            </span>
            <span style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <SecondaryButton
                onClick={() => {
                  onRead(conflict, false);
                  setConflict(null);
                }}
                style={{ height: 28, fontSize: 12.5 }}
              >
                Use the file’s version
              </SecondaryButton>
              <SecondaryButton
                onClick={() => {
                  onRead(conflict, true);
                  setConflict(null);
                }}
                style={{ height: 28, fontSize: 12.5 }}
              >
                Keep my edits
              </SecondaryButton>
            </span>
          </span>
        </Note>
      )}
      {error !== null && <RunError error={error} org={org} />}
      <CodeEditor
        key={file.path}
        id="deploy-edit"
        lang="apex"
        label={`${fileName(file)}, Apex ${what}`}
        value={file.text}
        onChange={onChange}
        onRun={() => dirty && void save()}
        onSave={() => dirty && void save()}
        indent={4}
        lineNumbers
        noWrap
        complete={(text, caret) => completeApex(text, caret, { objects: schema.names, describe: schema.lookup })}
        onNeed={schema.need}
        opensOn={opensApexSuggestions}
        copyWhat={what}
        style={{ flex: '1 1 auto', minHeight: 0 }}
        toolbar={
          <>
            <SecondaryButton onClick={() => void save()} disabled={saving || !dirty} title="Writes it to the file (⌘S)" style={{ height: 30 }}>
              {saving && <Spinner size={12} />}
              Save
            </SecondaryButton>
            <PrimaryButton onClick={() => void saveAndDeploy()} disabled={saving || !!canDeploy} title={canDeploy ?? `Saves it, then deploys this ${what} alone to ${org.name}`} style={{ height: 30 }}>
              {dirty ? 'Save and deploy…' : 'Deploy…'}
            </PrimaryButton>
            <span className="od-bar-note od-bar-hide" style={{ fontSize: 12.5, color: t.text2 }}>
              Deploys this {what} alone to {org.name}.
            </span>
            <span style={{ flex: 1 }} />
          </>
        }
      />
    </div>
  );
}
