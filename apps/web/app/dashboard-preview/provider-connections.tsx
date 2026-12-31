'use client';

import { useRef, useState } from 'react';

export interface ExampleModelReference {
  modelId: string;
  modelVersion: number;
}

type SimulatedStatus = 'pending' | 'passed' | 'unavailable';
type SimulatedResponse = { status: 'passed' } | { error: string } | unknown;
type TestRunner = (reference: ExampleModelReference) => Promise<SimulatedResponse>;

const examples: Array<ExampleModelReference & { label: string }> = [
  { modelId: '10000000-0000-4000-8000-000000000001', modelVersion: 1, label: 'Aster Text' },
  { modelId: '20000000-0000-4000-8000-000000000002', modelVersion: 1, label: 'Cinder Reasoner' },
  { modelId: '20000000-0000-4000-8000-000000000002', modelVersion: 2, label: 'Cinder Reasoner' },
];

function referenceKey(reference: ExampleModelReference): string {
  return `${reference.modelId}:${reference.modelVersion}`;
}

// Only fixed text may cross from a test result into the display.
export function testMessage(result: unknown): string {
  return result !== null &&
    typeof result === 'object' &&
    'status' in result &&
    result.status === 'passed'
    ? 'Connection test passed.'
    : 'Connection test unavailable.';
}

export default function ProviderConnectionsPreview({
  runTest = async () => ({ status: 'passed' }),
}: {
  runTest?: TestRunner;
}) {
  const [selected, setSelected] = useState(examples[0]!);
  const [status, setStatus] = useState<SimulatedStatus>('unavailable');
  const activeKey = useRef(referenceKey(examples[0]!));
  const attempt = useRef(0);

  function changeSelection(value: string) {
    const next = examples.find((example) => referenceKey(example) === value);
    if (!next) return;
    activeKey.current = value;
    attempt.current++;
    setSelected(next);
    setStatus('unavailable');
  }

  async function simulateTest() {
    const key = referenceKey(selected);
    const currentAttempt = ++attempt.current;
    activeKey.current = key;
    setStatus('pending');
    try {
      const result = await runTest({
        modelId: selected.modelId,
        modelVersion: selected.modelVersion,
      });
      if (activeKey.current === key && attempt.current === currentAttempt) {
        setStatus(testMessage(result) === 'Connection test passed.' ? 'passed' : 'unavailable');
      }
    } catch {
      if (activeKey.current === key && attempt.current === currentAttempt) {
        setStatus('unavailable');
      }
    }
  }

  const resultText =
    status === 'pending'
      ? 'Connection test pending.'
      : status === 'passed'
        ? 'Connection test passed.'
        : 'Connection test unavailable.';

  return (
    <section aria-labelledby="example-connections-heading">
      <h2 id="example-connections-heading">Example provider connection</h2>
      <p>Example data only. No connection is changed or tested; this is a simulation.</p>
      <p>Example connection · Credentials are not shown</p>
      <label htmlFor="example-model-reference">Example model reference</label>
      <select
        id="example-model-reference"
        value={referenceKey(selected)}
        onChange={(event) => changeSelection(event.currentTarget.value)}
      >
        {examples.map((example) => (
          <option key={referenceKey(example)} value={referenceKey(example)}>
            {example.label} · version {example.modelVersion}
          </option>
        ))}
      </select>
      <button type="button" onClick={() => void simulateTest()}>
        Simulate connection test
      </button>
      <p role="status">Simulated result: {resultText}</p>
    </section>
  );
}
