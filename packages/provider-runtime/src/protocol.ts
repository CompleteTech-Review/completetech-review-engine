import type { ProviderUsage } from '@ctr/core';

/** Owned, validated snapshot. Protocol implementations perform no I/O. */
export interface WireRequest {
  readonly model: string;
  readonly messages: readonly {
    readonly role: 'system' | 'user' | 'assistant';
    readonly content: string;
  }[];
  readonly maxOutputTokens: number;
  readonly jsonSchema?: Record<string, unknown>;
  readonly cacheSystemPrefix: boolean;
}

export interface WireResult {
  readonly text: string;
  readonly finishReason: 'stop' | 'length';
  readonly usage: ProviderUsage;
  /** Anthropic-only cache token observations; omitted fields were not reported. */
  readonly cacheUsage?: {
    readonly cacheReadInputTokens?: number;
    readonly cacheCreationInputTokens?: number;
  };
}

export interface WireStream {
  accept(event: string, data: unknown): { text?: string; completed?: WireResult };
  /** Reject truncated or incomplete streams. */
  finish(): void;
}

export interface VendorProtocol {
  readonly provider: 'anthropic';
  readonly origin: 'https://api.anthropic.com';
  readonly path: '/v1/messages';
  headers(apiKey: string): Record<string, string>;
  body(request: WireRequest, stream: boolean): Record<string, unknown>;
  response(raw: unknown, model: string): WireResult;
  stream(model: string): WireStream;
}
