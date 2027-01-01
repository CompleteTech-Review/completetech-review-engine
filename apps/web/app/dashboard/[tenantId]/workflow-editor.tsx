'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  parseDraft,
  previewDraft,
  SessionError,
  validateDraft,
  type Validation,
} from './workflow-data';
import { modelSelections, type ModelSelection } from './model-diagnostics';
import { remainingLifetime, type Snapshot } from './data';

type Identity = { userId: string; login: string; csrf: string };

export default function WorkflowEditor({
  tenantId,
  identity,
  source,
  onSourceChange,
  onInvalid,
}: {
  tenantId: string;
  identity: Identity & { snapshot: Snapshot };
  source: string;
  onSourceChange: (source: string) => void;
  onInvalid: (state: 'unavailable') => void;
}) {
  const [result, setResult] = useState<(Validation & { models: ModelSelection[] }) | null>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const [message, setMessage] = useState('');
  const [preview, setPreview] = useState('');
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const cancel = useCallback(() => {
    generation.current++;
    controller.current?.abort();
    controller.current = null;
  }, []);
  const clear = useCallback(() => {
    setResult(null);
    setPreview('');
    setMessage('');
    setBusy(false);
  }, []);
  useEffect(() => {
    clear();
    return cancel;
  }, [
    source,
    tenantId,
    identity.userId,
    identity.login,
    identity.csrf,
    identity.snapshot,
    clear,
    cancel,
  ]);

  const validate = async () => {
    cancel();
    clear();
    let draft: unknown;
    try {
      draft = parseDraft(source);
    } catch {
      setMessage('Enter valid JSON within the 256 KiB limit.');
      return;
    }
    try {
      setPreview(previewDraft(draft));
    } catch {
      setMessage('Unable to preview this draft.');
      return;
    }
    const current = generation.current;
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    const active = () =>
      generation.current === current &&
      !request.signal.aborted &&
      document.visibilityState === 'visible' &&
      remainingLifetime(identity.snapshot) > 0;
    try {
      const diagnostics = await validateDraft(tenantId, identity, draft, fetch, request.signal);
      if (active()) {
        setResult({ ...diagnostics, models: modelSelections(source, diagnostics) });
      }
    } catch (error) {
      if (active()) {
        if (error instanceof SessionError) onInvalid('unavailable');
        else setMessage('Validation is unavailable or access has changed.');
      }
    } finally {
      if (generation.current === current) setBusy(false);
    }
  };
  const editModel = (pin: ModelSelection) => {
    editor.current?.focus();
    editor.current?.setSelectionRange(pin.start, pin.end);
  };
  return (
    <section aria-label="Workflow editor">
      <h2>Workflow editor</h2>
      <p>
        Edit a JSON draft and validate it. Validation is diagnostic and does not activate a
        workflow.
      </p>
      {result ? (
        <p>Graph checks do not authorize models. This editor cannot activate a workflow.</p>
      ) : (
        <p>
          Model availability for your organization cannot be verified yet. Model choices cannot be
          approved, and this editor cannot activate a workflow.
        </p>
      )}
      <label htmlFor="workflow-draft">Workflow JSON</label>
      <br />
      <textarea
        ref={editor}
        id="workflow-draft"
        aria-invalid={
          result
            ? !result.graphValid || result.models.some((pin) => pin.reasons.length > 0)
            : undefined
        }
        rows={16}
        cols={65}
        value={source}
        onChange={(event) => {
          cancel();
          clear();
          onSourceChange(event.target.value);
        }}
        aria-describedby="workflow-diagnostics"
      />
      <div>
        <button type="button" onClick={() => void validate()} disabled={busy}>
          {busy ? 'Validating…' : 'Validate draft'}
        </button>
      </div>
      <div id="workflow-diagnostics" aria-live="polite">
        {message && <p>{message}</p>}
        {result && (
          <>
            <h3>Policy linter</h3>
            <p>
              {result.graphValid ? 'Graph checks passed.' : 'Graph or document checks failed.'}{' '}
              {result.complete
                ? 'Checks complete.'
                : 'Policy checks are incomplete. This draft is not certified.'}
            </p>
            <ul>
              {result.errors.map((issue, index) => (
                <li key={index}>
                  <strong>{issue.path.length ? issue.path.join(' / ') : 'Workflow'}</strong>:{' '}
                  {issue.message}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      {preview && (
        <>
          <h3>Draft preview</h3>
          <div aria-live="polite">
            {result && result.models.length > 0 && (
              <>
                <h4>Model selections</h4>
                <p>
                  If the tenant inventory is unavailable, model availability stays unverified. Only
                  explicit denials appear as blocked.
                </p>
                <ul aria-label="Model selections">
                  {result.models.map((pin) => (
                    <ModelRow key={pin.index} pin={pin} onEdit={editModel} />
                  ))}
                </ul>
              </>
            )}
          </div>
          <pre>{preview}</pre>
        </>
      )}
    </section>
  );
}

function ModelRow({ pin, onEdit }: { pin: ModelSelection; onEdit: (pin: ModelSelection) => void }) {
  const reasonId = `model-block-${pin.index}`;
  return (
    <li>
      <strong>{pin.id}</strong> · Provider <code>{pin.provider}</code> · Model{' '}
      <code>{pin.model}</code> · Revision <code>{pin.modelRevision}</code>
      {pin.reasons.length ? (
        <>
          <p id={reasonId}>
            <strong>Blocked</strong> {pin.reasons.join(' ')}
          </p>
          <button type="button" aria-describedby={reasonId} onClick={() => onEdit(pin)}>
            Edit model for {pin.id}
          </button>
        </>
      ) : (
        <p>Unverified</p>
      )}
    </li>
  );
}
