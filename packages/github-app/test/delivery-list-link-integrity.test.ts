import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DeliveryError, listInternal, listInternalWithCompleteness } from '../src/client.js';

const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
let dir: string;
let privateKeyPath: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ctr-delivery-link-integrity-'));
  privateKeyPath = join(dir, 'synthetic.pem');
  await writeFile(privateKeyPath, key.export({ format: 'pem', type: 'pkcs8' }));
});

afterAll(async () => {
  await rm(dir, { recursive: true });
});

const env = () => ({
  CTR_REVIEW_APP_CLIENT_ID: 'Iv1.synthetic123',
  CTR_REVIEW_APP_PRIVATE_KEY_PATH: privateKeyPath,
});

const entry = (id: number) => ({
  id,
  delivered_at: '2026-01-01T00:00:00Z',
  status_code: 200,
  redelivery: false,
  payload: 'PRIVATE_PAYLOAD',
});

const metadata = (id: number) => ({
  id,
  deliveredAt: '2026-01-01T00:00:00Z',
  statusCode: 200,
  redelivery: false,
});

const nextUrl = (cursor: string) =>
  `https://api.github.com/app/hook/deliveries?per_page=100&cursor=${cursor}`;

const response = (id: number, link?: string) =>
  new Response(JSON.stringify([entry(id)]), link ? { headers: { link } } : undefined);

const readers = [
  {
    name: 'listInternal',
    call: (transport: typeof fetch) => listInternal('review', env(), transport),
    expectRows: (rows: number[]) => rows.map(metadata),
  },
  {
    name: 'listInternalWithCompleteness',
    call: (transport: typeof fetch) => listInternalWithCompleteness('review', env(), transport),
    expectRows: (rows: number[], complete: boolean) => ({
      deliveries: rows.map(metadata),
      complete,
    }),
  },
] as const;

describe('delivery list link integrity', () => {
  describe.each(readers)('$name', ({ call, expectRows }) => {
    it('follows a next relation followed by another link parameter', async () => {
      let page = 0;
      const requested: string[] = [];
      const transport = vi.fn(async (url: string | URL | Request) => {
        requested.push(String(url));
        page++;
        if (page === 1) {
          return response(
            1,
            `<${nextUrl('page2')}>; rel="next"; title="next, page; two", <https://api.github.com/app/hook/deliveries?per_page=100>; rel="first"`,
          );
        }
        return response(2);
      });

      const result = await call(transport);
      expect(result).toEqual(expectRows([1, 2], true));
      expect(transport).toHaveBeenCalledTimes(2);
      expect(requested).toEqual([
        'https://api.github.com/app/hook/deliveries?per_page=100',
        'https://api.github.com/app/hook/deliveries?per_page=100&cursor=page2',
      ]);
    });

    it('supports reordered parameters, unquoted rel tokens, case-insensitive rel, and quoted delimiters', async () => {
      let page = 0;
      const transport = vi.fn(async () => {
        page++;
        if (page === 1) {
          return response(
            1,
            `<https://api.github.com/other?a=1,2;3>; rel="prev"; title="skip, <https://evil.example/>; rel=\\"next\\"", <${nextUrl('page2')}>; title="p2"; REL=next; type="application/json"`,
          );
        }
        if (page === 2) {
          return response(
            2,
            `<${nextUrl('page3')}>; title="more"; rel="first NEXT"; custom="a; b, c"`,
          );
        }
        return response(
          3,
          `<https://api.github.com/app/hook/deliveries?per_page=100>; rel="prev", <https://api.github.com/app/hook/deliveries?per_page=100>; rel="next-page"`,
        );
      });

      const result = await call(transport);
      expect(result).toEqual(expectRows([1, 2, 3], true));
      expect(transport).toHaveBeenCalledTimes(3);
    });

    it('stops at three pages and marks completeness false when a parameterized next link remains', async () => {
      let page = 0;
      const transport = vi.fn(async () => {
        page++;
        return response(page, `<${nextUrl(`page${page + 1}`)}>; rel="next"; title="more"`);
      });

      const result = await call(transport);
      expect(result).toEqual(expectRows([1, 2, 3], false));
      expect(transport).toHaveBeenCalledTimes(3);
      expect(JSON.stringify(result)).not.toMatch(/cursor|page4|PRIVATE_PAYLOAD/);
    });

    it('ignores unrelated relations whose parameters contain quoted next text', async () => {
      const transport = vi.fn(async () =>
        response(
          1,
          `<https://api.github.com/app/hook/deliveries?per_page=100>; rel="prev"; title="see, <https://api.github.com/app/hook/deliveries?cursor=fake>; rel=\\"next\\""`,
        ),
      );

      const result = await call(transport);
      expect(result).toEqual(expectRows([1], true));
      expect(transport).toHaveBeenCalledTimes(1);
    });

    it('rejects an invalid later page without returning partial rows and releases the active reader', async () => {
      let page = 0;
      const sentinel = 'SECRET_LINK_TOKEN';
      const transport = vi.fn(async () => {
        page++;
        if (page === 1) {
          return response(1, `<${nextUrl('page2')}>; rel="next"; title="valid"`);
        }
        return response(
          2,
          `<https://evil.example/app/hook/deliveries?cursor=${sentinel}>; rel="next"; title="${sentinel}"`,
        );
      });

      await expect(call(transport)).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof DeliveryError &&
          error.reason === 'response' &&
          error.message === 'Delivery listing failed: response' &&
          !error.message.includes(sentinel),
      );
      expect(transport).toHaveBeenCalledTimes(2);

      // Active guard must be released after failure.
      const recovery = await call(vi.fn(async () => response(9)));
      expect(recovery).toEqual(expectRows([9], true));
    });

    it('rejects control characters in link header via injected headers and omits contents from diagnostics', async () => {
      const sentinel = 'SECRET_CTL_LINK';
      const transport = vi.fn(async () => {
        const res = response(1);
        const headers = {
          get: (name: string) =>
            name.toLowerCase() === 'link'
              ? `<${nextUrl(sentinel)}>; rel="next"; title="bad\nline"`
              : res.headers.get(name),
        };
        return {
          status: res.status,
          body: res.body,
          headers,
        } as unknown as Response;
      });
      await expect(call(transport)).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof DeliveryError &&
          error.reason === 'response' &&
          error.message === 'Delivery listing failed: response' &&
          !error.message.includes(sentinel),
      );
      expect(transport).toHaveBeenCalledTimes(1);

      const recovery = await call(vi.fn(async () => response(7)));
      expect(recovery).toEqual(expectRows([7], true));
    });

    it.each([
      [
        'duplicate next targets with different parameters',
        `<${nextUrl('a')}>; rel="next"; title="one", <${nextUrl('b')}>; title="two"; rel="next"`,
      ],
      [
        'duplicate next via multi-token rel',
        `<${nextUrl('a')}>; rel="first next", <${nextUrl('b')}>; rel="NEXT"`,
      ],
      ['duplicate rel parameter on same link', `<${nextUrl('a')}>; rel="next"; rel="prev"`],
      ['extended rel* parameter', `<${nextUrl('a')}>; rel*="utf-8''next"`],
      ['unterminated quoted parameter', `<${nextUrl('a')}>; rel="next"; title="oops`],
      ['missing angle bracket terminator', `<${nextUrl('a')}; rel="next"`],
      ['trailing comma', `<${nextUrl('a')}>; rel="next",`],
      ['dangling escape in quoted parameter', `<${nextUrl('a')}>; rel="next"; title="abc\\`],
      ['rel parameter without value', `<${nextUrl('a')}>; rel`],
      ['unexpected text after URI', `<${nextUrl('a')}> garbage; rel="next"`],
      [
        'invalid escaped duplicate next',
        `<${nextUrl('a')}>; rel="next", <${nextUrl('b')}>; rel="n\\ext"`,
      ],
      ['oversized link header', `<${nextUrl('a')}>; rel="next"; title="${'x'.repeat(4096)}"`],
      [
        'disallowed origin on parameterized next',
        `<https://evil.example/app/hook/deliveries?cursor=SECRET_LINK>; rel="next"; title="more"`,
      ],
      [
        'disallowed path on parameterized next',
        `<https://api.github.com/other?cursor=SECRET_LINK>; rel="next"; title="more"`,
      ],
      [
        'disallowed query on parameterized next',
        `<${nextUrl('SECRET_LINK')}&extra=1>; rel="next"; title="more"`,
      ],
      [
        'cursor loop across parameterized next links',
        `<${nextUrl('loop_token')}>; rel="next"; title="more"`,
      ],
    ])('rejects %s and omits link contents from diagnostics', async (label, link) => {
      const transport = vi.fn(async () => response(1, link));
      await expect(call(transport)).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof DeliveryError &&
          error.reason === 'response' &&
          error.message === 'Delivery listing failed: response' &&
          !error.message.includes('SECRET_LINK') &&
          !error.message.includes('loop_token') &&
          !error.message.includes('evil.example'),
      );
      expect(transport).toHaveBeenCalledTimes(
        label === 'cursor loop across parameterized next links' ? 2 : 1,
      );

      const recovery = await call(vi.fn(async () => response(7)));
      expect(recovery).toEqual(expectRows([7], true));
    });
  });
});
