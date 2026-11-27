import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifySignature } from '../src/guard/verify-signature';
import { signRequestForTests } from '../src/testing';

const KEY = 'gpsk_test_key';
const NOW = 1_718_700_000;
const BODY = '{"query":"{ me { id } }"}';

/** Independent implementation of the documented formula, shares no code with src. */
function referenceSign(
  method: string,
  pathAndQuery: string,
  ts: string,
  body: string,
  key: string,
) {
  const bodyHash = createHash('sha256').update(Buffer.from(body, 'utf8')).digest('hex');
  const canonical = `${method}\n${pathAndQuery}\n${ts}\n${bodyHash}`;
  return 'v1=' + createHmac('sha256', Buffer.from(key, 'utf8')).update(canonical).digest('base64');
}

function signed(opts: {
  method?: string;
  pathAndQuery?: string;
  body?: string;
  key?: string;
  timestamp?: number;
}) {
  const method = opts.method ?? 'POST';
  const pathAndQuery = opts.pathAndQuery ?? '/shop-api';
  const body = opts.body ?? BODY;
  const headers = signRequestForTests({
    method,
    pathAndQuery,
    body,
    key: opts.key ?? KEY,
    timestamp: opts.timestamp ?? NOW,
  });
  return {
    method,
    pathAndQuery,
    rawBody: Buffer.from(body, 'utf8'),
    timestamp: headers['gp-timestamp'],
    signature: headers['gp-signature'],
  };
}

describe('verifySignature', () => {
  it('matches the documented known vector', () => {
    const expected = 'v1=708YYmz8ifG4D6z8Fl1XVh1oIDtn8NFRhNkTZPR+ZWM=';
    // the reference implementation and the shared builder both agree with the docs
    expect(referenceSign('POST', '/graphql?op=ping', String(NOW), BODY, KEY)).toBe(expected);
    expect(
      signRequestForTests({
        method: 'POST',
        pathAndQuery: '/graphql?op=ping',
        body: BODY,
        key: KEY,
        timestamp: NOW,
      }),
    ).toEqual({ 'gp-timestamp': String(NOW), 'gp-signature': expected });
    const result = verifySignature(
      {
        method: 'POST',
        pathAndQuery: '/graphql?op=ping',
        rawBody: Buffer.from(BODY),
        timestamp: String(NOW),
        signature: expected,
      },
      [KEY],
      NOW,
    );
    expect(result).toEqual({ ok: true });
  });

  it('accepts a signature computed independently with node:crypto', () => {
    const body = '{ "query" : "{ activeChannel { code } }" }';
    const signature = referenceSign('POST', '/shop-api', String(NOW - 10), body, 'gpsk_other');
    expect(
      verifySignature(
        {
          method: 'POST',
          pathAndQuery: '/shop-api',
          rawBody: Buffer.from(body),
          timestamp: String(NOW - 10),
          signature,
        },
        ['gpsk_other'],
        NOW,
      ),
    ).toEqual({ ok: true });
  });

  it('accepts a valid signature', () => {
    expect(verifySignature(signed({}), [KEY], NOW)).toEqual({ ok: true });
  });

  it('uppercases the method', () => {
    const input = { ...signed({ method: 'POST' }), method: 'post' };
    expect(verifySignature(input, [KEY], NOW)).toEqual({ ok: true });
  });

  it('rejects the same body with an extra space as mismatch', () => {
    const input = signed({});
    input.rawBody = Buffer.from(BODY.replace(':', ': '), 'utf8');
    expect(verifySignature(input, [KEY], NOW)).toEqual({ ok: false, reason: 'mismatch' });
  });

  it('rejects a different path or method as mismatch', () => {
    expect(verifySignature({ ...signed({}), pathAndQuery: '/admin-api' }, [KEY], NOW)).toEqual({
      ok: false,
      reason: 'mismatch',
    });
    expect(verifySignature({ ...signed({}), method: 'PUT' }, [KEY], NOW)).toEqual({
      ok: false,
      reason: 'mismatch',
    });
  });

  it('rejects a wrong key as mismatch', () => {
    expect(verifySignature(signed({ key: 'gpsk_wrong' }), [KEY], NOW)).toEqual({
      ok: false,
      reason: 'mismatch',
    });
  });

  it('accepts 299 s old and 300 s old, rejects 301 s old as stale', () => {
    expect(verifySignature(signed({ timestamp: NOW - 299 }), [KEY], NOW)).toEqual({ ok: true });
    expect(verifySignature(signed({ timestamp: NOW - 300 }), [KEY], NOW)).toEqual({ ok: true });
    expect(verifySignature(signed({ timestamp: NOW - 301 }), [KEY], NOW)).toEqual({
      ok: false,
      reason: 'stale',
    });
  });

  it('rejects a timestamp 301 s in the future as stale', () => {
    expect(verifySignature(signed({ timestamp: NOW + 299 }), [KEY], NOW)).toEqual({ ok: true });
    expect(verifySignature(signed({ timestamp: NOW + 301 }), [KEY], NOW)).toEqual({
      ok: false,
      reason: 'stale',
    });
  });

  it.each(['abc', '1718700000.5', '-1718700000', '1e9', ' 1718700000', '0x10', ''.padEnd(20, '9')])(
    'rejects the non-integer or absurd timestamp %j as stale',
    (timestamp) => {
      expect(verifySignature({ ...signed({}), timestamp }, [KEY], NOW)).toEqual({
        ok: false,
        reason: 'stale',
      });
    },
  );

  it('reports missing headers as missing', () => {
    const input = signed({});
    expect(verifySignature({ ...input, signature: undefined }, [KEY], NOW)).toEqual({
      ok: false,
      reason: 'missing',
    });
    expect(verifySignature({ ...input, timestamp: undefined }, [KEY], NOW)).toEqual({
      ok: false,
      reason: 'missing',
    });
    expect(verifySignature({ ...input, signature: '' }, [KEY], NOW)).toEqual({
      ok: false,
      reason: 'missing',
    });
  });

  it('reports a v2 or unprefixed signature as unsupported-version', () => {
    const input = signed({});
    const sig = input.signature.slice(3);
    expect(verifySignature({ ...input, signature: 'v2=' + sig }, [KEY], NOW)).toEqual({
      ok: false,
      reason: 'unsupported-version',
    });
    expect(verifySignature({ ...input, signature: sig }, [KEY], NOW)).toEqual({
      ok: false,
      reason: 'unsupported-version',
    });
  });

  it('rejects malformed signature values as mismatch without throwing', () => {
    const input = signed({});
    for (const signature of ['v1=', 'v1=!!!', 'v1=' + 'A'.repeat(1000), 'v1=Zm9v', 'v1=ü€']) {
      expect(verifySignature({ ...input, signature }, [KEY], NOW)).toEqual({
        ok: false,
        reason: 'mismatch',
      });
    }
  });

  it('accepts the second key of [old, new] during rotation', () => {
    expect(verifySignature(signed({ key: 'gpsk_new' }), ['gpsk_old', 'gpsk_new'], NOW)).toEqual({
      ok: true,
    });
  });

  it('rejects everything when no key is configured', () => {
    expect(verifySignature(signed({}), [], NOW)).toEqual({ ok: false, reason: 'mismatch' });
  });

  it('signs a GET with its query string and an empty body', () => {
    const pathAndQuery = '/shop-api?query=%7B%20activeChannel%20%7B%20code%20%7D%20%7D';
    const signature = referenceSign('GET', pathAndQuery, String(NOW), '', KEY);
    const input = {
      method: 'GET',
      pathAndQuery,
      rawBody: Buffer.alloc(0),
      timestamp: String(NOW),
      signature,
    };
    expect(verifySignature(input, [KEY], NOW)).toEqual({ ok: true });
    expect(verifySignature({ ...input, pathAndQuery: '/shop-api' }, [KEY], NOW)).toEqual({
      ok: false,
      reason: 'mismatch',
    });
  });
});
