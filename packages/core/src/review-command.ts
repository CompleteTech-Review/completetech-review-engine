/** Source-only replacement grammar for #1238 / #358; recognition grants no authority. */
export type ReviewCommand =
  | Readonly<{ kind: 'review' }>
  | Readonly<{ kind: 'full' }>
  | Readonly<{ kind: 'override'; reason: string }>
  | Readonly<{ kind: 'dismiss'; reason: string }>
  | Readonly<{ kind: 'help'; help: typeof REVIEW_COMMAND_HELP }>;

/** UTF-8 byte caps, checked without truncating or normalizing the supplied text. */
export const REVIEW_COMMAND_LIMITS = Object.freeze({ inputBytes: 2048, reasonBytes: 1000 });

/** Constant transport-neutral text; never interpolate an input or reason into help. */
export const REVIEW_COMMAND_HELP =
  'Review command forms: `/review`, `/review full`, `/review override <reason>`, ' +
  '`/review dismiss <reason>`. Use one complete lowercase command on one line, with single ' +
  'ASCII spaces between command fields and no surrounding whitespace. Override and dismiss ' +
  'require a nonblank reason of at most 1000 UTF-8 bytes, with no leading or trailing whitespace. ' +
  'The complete input must be at most 2048 UTF-8 bytes; controls, format characters and malformed ' +
  'Unicode are rejected. Recognition only: execution requires separate permission, current-head ' +
  'and audit checks. No override or dismissal has been applied.';

const help: ReviewCommand = Object.freeze({ kind: 'help', help: REVIEW_COMMAND_HELP });

/**
 * Parse one complete command, never an example or a command extracted from prose.
 * Accepted reasons are immutable untrusted data, preserved exactly and never parsed recursively.
 * There is no authorization, execution, reply, state change, audit publication or I/O here.
 */
export function parseReviewCommand(source: unknown): ReviewCommand {
  if (
    typeof source !== 'string' ||
    source.length > REVIEW_COMMAND_LIMITS.inputBytes ||
    Buffer.byteLength(source, 'utf8') > REVIEW_COMMAND_LIMITS.inputBytes
  )
    return help;

  // With Unicode mode, Cs matches lone surrogates, but not valid supplementary characters.
  // Reject before any matching; trimming could promote an indented example or hide a control.
  if (/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(source)) return help;
  if (source === '/review') return Object.freeze({ kind: 'review' });
  if (source === '/review full') return Object.freeze({ kind: 'full' });

  for (const kind of ['override', 'dismiss'] as const) {
    const prefix = `/review ${kind} `;
    if (!source.startsWith(prefix)) continue;
    const reason = source.slice(prefix.length);
    if (
      Buffer.byteLength(reason, 'utf8') > REVIEW_COMMAND_LIMITS.reasonBytes ||
      reason.length === 0 ||
      reason.trim() !== reason
    )
      return help;
    return Object.freeze({ kind, reason });
  }
  return help;
}
