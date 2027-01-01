export const PRIVATE_TOOL_ARGUMENTS = '{"secret":"private-tool-arguments"}';
export const PRIVATE_BODY_TEXT = 'private response body must not appear in diagnostics';

export function sse(events: readonly Record<string, unknown>[]): Response {
  return new Response(
    events
      .map((event, sequence_number) => {
        const payload = event['type']?.toString().startsWith('response.')
          ? { ...event, sequence_number }
          : event;
        return `event: ${String(event['type'])}\ndata: ${JSON.stringify(payload)}\n\n`;
      })
      .join(''),
    { headers: { 'content-type': 'text/event-stream' } },
  );
}

export function hasPrivatePayload(value: unknown): boolean {
  const text = JSON.stringify(value);
  return text.includes(PRIVATE_TOOL_ARGUMENTS) || text.includes(PRIVATE_BODY_TEXT);
}
