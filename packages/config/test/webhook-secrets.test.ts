import { describe, expect, it } from 'vitest';
import { ConfigError, parseConfig, redactConfig } from '../src/index.js';

const REVIEW_CURRENT = 'review-current-secret-0001';
const REVIEW_PREVIOUS = 'review-previous-secret-0002';
const PLANNER_CURRENT = 'planner-current-secret-0003';
const PLANNER_PREVIOUS = 'planner-previous-secret-0004';

describe('webhook secrets: accepted configurations', () => {
  it('accepts a current and a previous secret for each app', () => {
    const config = parseConfig({
      GITHUB_WEBHOOK_SECRET: REVIEW_CURRENT,
      GITHUB_WEBHOOK_SECRET_PREVIOUS: REVIEW_PREVIOUS,
      GITHUB_PLANNER_WEBHOOK_SECRET: PLANNER_CURRENT,
      GITHUB_PLANNER_WEBHOOK_SECRET_PREVIOUS: PLANNER_PREVIOUS,
    });
    expect(config.GITHUB_WEBHOOK_SECRET).toBe(REVIEW_CURRENT);
    expect(config.GITHUB_WEBHOOK_SECRET_PREVIOUS).toBe(REVIEW_PREVIOUS);
    expect(config.GITHUB_PLANNER_WEBHOOK_SECRET).toBe(PLANNER_CURRENT);
    expect(config.GITHUB_PLANNER_WEBHOOK_SECRET_PREVIOUS).toBe(PLANNER_PREVIOUS);
  });

  it('keeps the secret bytes exactly, without trimming', () => {
    const padded = `  ${REVIEW_CURRENT}  `;
    const config = parseConfig({ GITHUB_WEBHOOK_SECRET: padded });
    expect(config.GITHUB_WEBHOOK_SECRET).toBe(padded);
  });

  it('never gives the planner a value from the review secrets', () => {
    const config = parseConfig({
      GITHUB_WEBHOOK_SECRET: REVIEW_CURRENT,
      GITHUB_WEBHOOK_SECRET_PREVIOUS: REVIEW_PREVIOUS,
    });
    expect(config.GITHUB_PLANNER_WEBHOOK_SECRET).toBeUndefined();
    expect(config.GITHUB_PLANNER_WEBHOOK_SECRET_PREVIOUS).toBeUndefined();
  });

  it('treats blank previous secrets as unset, with or without a current secret', () => {
    const withCurrent = parseConfig({
      GITHUB_WEBHOOK_SECRET: REVIEW_CURRENT,
      GITHUB_WEBHOOK_SECRET_PREVIOUS: '',
      GITHUB_PLANNER_WEBHOOK_SECRET: '',
      GITHUB_PLANNER_WEBHOOK_SECRET_PREVIOUS: '',
    });
    expect(withCurrent.GITHUB_WEBHOOK_SECRET_PREVIOUS).toBeUndefined();
    expect(withCurrent.GITHUB_PLANNER_WEBHOOK_SECRET).toBeUndefined();
    expect(parseConfig({}).GITHUB_WEBHOOK_SECRET_PREVIOUS).toBeUndefined();
  });
});

describe('webhook secrets: rejected configurations', () => {
  it('rejects a review previous secret without a review current secret', () => {
    expect(() => parseConfig({ GITHUB_WEBHOOK_SECRET_PREVIOUS: REVIEW_PREVIOUS })).toThrow(
      ConfigError,
    );
    expect(() => parseConfig({ GITHUB_WEBHOOK_SECRET_PREVIOUS: REVIEW_PREVIOUS })).toThrow(
      'GITHUB_WEBHOOK_SECRET_PREVIOUS: requires GITHUB_WEBHOOK_SECRET to be set',
    );
  });

  it('rejects a planner previous secret without a planner current secret', () => {
    expect(() =>
      parseConfig({
        GITHUB_WEBHOOK_SECRET: REVIEW_CURRENT,
        GITHUB_PLANNER_WEBHOOK_SECRET_PREVIOUS: PLANNER_PREVIOUS,
      }),
    ).toThrow('GITHUB_PLANNER_WEBHOOK_SECRET_PREVIOUS: requires GITHUB_PLANNER_WEBHOOK_SECRET');
  });

  it('does not let a review secret satisfy the planner previous-requires-current rule', () => {
    expect(() =>
      parseConfig({
        GITHUB_WEBHOOK_SECRET: REVIEW_CURRENT,
        GITHUB_PLANNER_WEBHOOK_SECRET_PREVIOUS: PLANNER_PREVIOUS,
      }),
    ).toThrow(ConfigError);
  });

  it.each([
    'GITHUB_WEBHOOK_SECRET_PREVIOUS',
    'GITHUB_PLANNER_WEBHOOK_SECRET',
    'GITHUB_PLANNER_WEBHOOK_SECRET_PREVIOUS',
  ])('rejects a short %s with a message that does not echo the value', (name) => {
    const short = 'short-value-9';
    const env: Record<string, string> = { GITHUB_WEBHOOK_SECRET: REVIEW_CURRENT };
    if (name === 'GITHUB_PLANNER_WEBHOOK_SECRET_PREVIOUS') {
      env['GITHUB_PLANNER_WEBHOOK_SECRET'] = PLANNER_CURRENT;
    }
    env[name] = short;

    let message = '';
    try {
      parseConfig(env);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain(`${name}:`);
    expect(message).not.toContain(short);
  });

  it('does not echo a rejected previous secret in its error', () => {
    let message = '';
    try {
      parseConfig({ GITHUB_WEBHOOK_SECRET_PREVIOUS: REVIEW_PREVIOUS });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).not.toContain(REVIEW_PREVIOUS);
  });
});

describe('webhook secrets: redaction', () => {
  it('redacts every webhook secret, current and previous, for both apps', () => {
    const config = parseConfig({
      GITHUB_WEBHOOK_SECRET: REVIEW_CURRENT,
      GITHUB_WEBHOOK_SECRET_PREVIOUS: REVIEW_PREVIOUS,
      GITHUB_PLANNER_WEBHOOK_SECRET: PLANNER_CURRENT,
      GITHUB_PLANNER_WEBHOOK_SECRET_PREVIOUS: PLANNER_PREVIOUS,
    });
    const view = redactConfig(config);
    for (const key of [
      'GITHUB_WEBHOOK_SECRET',
      'GITHUB_WEBHOOK_SECRET_PREVIOUS',
      'GITHUB_PLANNER_WEBHOOK_SECRET',
      'GITHUB_PLANNER_WEBHOOK_SECRET_PREVIOUS',
    ]) {
      expect(view[key], key).toBe('[redacted]');
    }
    const serialized = JSON.stringify(view);
    for (const value of [REVIEW_CURRENT, REVIEW_PREVIOUS, PLANNER_CURRENT, PLANNER_PREVIOUS]) {
      expect(serialized).not.toContain(value);
    }
  });

  it('keeps an unset webhook secret as undefined rather than redacting it', () => {
    const view = redactConfig(parseConfig({}));
    expect(view['GITHUB_PLANNER_WEBHOOK_SECRET']).toBeUndefined();
    expect(view['GITHUB_PLANNER_WEBHOOK_SECRET_PREVIOUS']).toBeUndefined();
  });
});
