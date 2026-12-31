'use client';

import { useEffect, useRef, useState } from 'react';
import {
  parseDraft,
  locateDiagnostic,
  previewDraft,
  SessionError,
  validateDraft,
  type Validation,
} from './workflow-data';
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
  const [result, setResult] = useState<Validation | null>(null);
  const [resultSource, setResultSource] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [preview, setPreview] = useState('');
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  useEffect(
    () => () => {
      generation.current++;
      controller.current?.abort();
    },
    [],
  );
  const invalidate = () => {
    generation.current++;
    controller.current?.abort();
    setResult(null);
    setResultSource(null);
    setPreview('');
    setMessage('');
    setBusy(false);
  };
  useEffect(() => {
    invalidate();
  }, [source, tenantId, identity.userId, identity.login, identity.csrf]);
  const validate = async () => {
    invalidate();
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
    try {
      const diagnostics = await validateDraft(tenantId, identity, draft, fetch, request.signal);
      if (generation.current === current) {
        setResult(diagnostics);
        setResultSource(source);
      }
    } catch (error) {
      if (
        generation.current === current &&
        !request.signal.aborted &&
        document.visibilityState === 'visible' &&
        remainingLifetime(identity.snapshot) > 0
      ) {
        if (error instanceof SessionError) onInvalid('unavailable');
        else setMessage('Validation is unavailable or access has changed.');
      }
    } finally {
      if (generation.current === current) setBusy(false);
    }
  };
  return (
    <section aria-label="Workflow editor">
      <h2>Workflow editor</h2>
      <p>
        Edit a JSON draft and validate it. Validation is diagnostic and does not activate a
        workflow.
      </p>
      <p>
        Model availability for your organization cannot be verified yet. Model choices cannot be
        approved, and this editor cannot activate a workflow.
      </p>
      <label htmlFor="workflow-draft">Workflow JSON</label>
      <br />
      <textarea
        ref={textarea}
        id="workflow-draft"
        rows={16}
        cols={65}
        value={source}
        onChange={(event) => {
          invalidate();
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
        {result && resultSource === source && (
          <>
            <h3>Policy linter</h3>
            <p>
              {result.graphValid ? 'Graph checks passed.' : 'Graph or document checks failed.'}{' '}
              {result.complete
                ? 'Checks complete.'
                : 'Policy checks are incomplete; this draft is not certified.'}
            </p>
            <ul>
              {result.errors.map((issue, index) => (
                <li key={index}>
                  <strong>{issue.path.length ? issue.path.join(' / ') : 'Workflow'}</strong>:{' '}
                  {issue.message}{' '}
                  <button
                    type="button"
                    onClick={() => {
                      const range = locateDiagnostic(source, issue.path);
                      const input = textarea.current;
                      if (!input) return;
                      input.focus();
                      if (range) input.setSelectionRange(range.offset, range.offset + range.length);
                      else input.select();
                    }}
                  >
                    {locateDiagnostic(source, issue.path)
                      ? 'Show location in JSON'
                      : 'Select workflow document'}
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      {preview && (
        <>
          <h3>Draft preview</h3>
          <pre>{preview}</pre>
        </>
      )}
    </section>
  );
}
