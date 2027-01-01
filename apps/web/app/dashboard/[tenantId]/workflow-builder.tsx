'use client';

import { useEffect, useRef, useState } from 'react';
import WorkflowEditor from './workflow-editor';
import { moveNode, readNodes, type BuilderNode } from './workflow-builder-data';
import type { Snapshot } from './data';

/** Offline draft surface, intentionally not mounted pending release readiness. */
export default function WorkflowBuilder({
  tenantId,
  identity,
  source,
  onSourceChange,
  onInvalid,
}: {
  tenantId: string;
  identity: { userId: string; login: string; csrf: string; snapshot: Snapshot };
  source: string;
  onSourceChange: (source: string) => void;
  onInvalid: (state: 'unavailable') => void;
}) {
  const drag = useRef<{ index: number; source: string } | null>(null);
  const controls = useRef(
    new Map<
      string,
      { up: HTMLButtonElement | null; down: HTMLButtonElement | null; item: HTMLLIElement | null }
    >(),
  );
  const focusAfterMove = useRef<{ id: string; direction: 'up' | 'down'; source: string } | null>(
    null,
  );
  const [announcement, setAnnouncement] = useState('');
  const [revision, setRevision] = useState(0);
  let nodes: BuilderNode[] | null = null;
  try {
    nodes = readNodes(source);
  } catch {
    /* The editor retains the draft for repair. */
  }
  useEffect(() => {
    const target = focusAfterMove.current;
    if (!target) return;
    focusAfterMove.current = null;
    if (source !== target.source) return;
    const node = controls.current.get(target.id);
    const opposite = target.direction === 'up' ? 'down' : 'up';
    const preferred = node?.[target.direction];
    const fallback = node?.[opposite];
    if (preferred && !preferred.disabled) preferred.focus();
    else if (fallback && !fallback.disabled) fallback.focus();
    else node?.item?.focus();
  }, [source]);
  const move = (from: number, to: number, original: string, restoreFocus = false) => {
    if (original !== source) return;
    const updated = moveNode(source, from, to);
    if (updated !== null) {
      if (restoreFocus) {
        focusAfterMove.current = {
          id: nodes?.[from]?.id ?? 'node',
          direction: to < from ? 'up' : 'down',
          source: updated,
        };
      }
      onSourceChange(updated);
      setRevision((value) => value + 1);
      setAnnouncement(`Moved ${nodes?.[from]?.id ?? 'node'} to position ${to + 1}.`);
    }
  };
  return (
    <section aria-label="Workflow builder">
      <h2>Workflow builder draft</h2>
      <p>
        Reorder the display by dragging nodes or using the move buttons. Dependencies determine
        execution; edit nodes and connections in JSON below. Model availability is not verified.
      </p>
      {nodes === null ? (
        <p>Enter a JSON document with uniquely named nodes to use the builder.</p>
      ) : (
        <ol>
          {nodes.map((node, index) => (
            <li
              key={node.id}
              ref={(element) => {
                const controlsForNode = controls.current.get(node.id) ?? {
                  up: null,
                  down: null,
                  item: null,
                };
                controlsForNode.item = element;
                controls.current.set(node.id, controlsForNode);
              }}
              tabIndex={-1}
              draggable
              onDragStart={(event) => {
                drag.current = { index, source };
                event.dataTransfer.effectAllowed = 'move';
              }}
              onDragEnd={() => {
                drag.current = null;
              }}
              onDragOver={(event) => {
                if (drag.current) event.preventDefault();
              }}
              onDrop={(event) => {
                event.preventDefault();
                const item = drag.current;
                drag.current = null;
                if (item) move(item.index, index, item.source);
              }}
            >
              {node.id} ({node.type}){' '}
              <button
                type="button"
                disabled={index === 0}
                onClick={() => move(index, index - 1, source, true)}
                aria-label={`Move ${node.id} up`}
                ref={(element) => {
                  const controlsForNode = controls.current.get(node.id) ?? {
                    up: null,
                    down: null,
                    item: null,
                  };
                  controlsForNode.up = element;
                  controls.current.set(node.id, controlsForNode);
                }}
              >
                Move up
              </button>{' '}
              <button
                type="button"
                disabled={index === nodes!.length - 1}
                onClick={() => move(index, index + 1, source, true)}
                aria-label={`Move ${node.id} down`}
                ref={(element) => {
                  const controlsForNode = controls.current.get(node.id) ?? {
                    up: null,
                    down: null,
                    item: null,
                  };
                  controlsForNode.down = element;
                  controls.current.set(node.id, controlsForNode);
                }}
              >
                Move down
              </button>
            </li>
          ))}
        </ol>
      )}
      <p aria-live="polite">{announcement}</p>
      <WorkflowEditor
        key={revision}
        tenantId={tenantId}
        identity={identity}
        source={source}
        onSourceChange={onSourceChange}
        onInvalid={onInvalid}
      />
    </section>
  );
}
