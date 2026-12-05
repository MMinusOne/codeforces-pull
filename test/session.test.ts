import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Impit } from 'impit';
import { HttpSession } from '../src/session.ts';

test('HTTP session imports cookies, preserves server cookies, and uses manual redirects', async context => {
  const root = await mkdtemp(join(tmpdir(), 'codeforces-session-test-'));
  const cookiePath = join(root, 'cookies.json');
  const imported = join(root, 'import.txt');
  const calls: RequestInit[] = [];
  context.mock.method(globalThis, 'fetch', async (_url: URL, init: RequestInit) => {
    calls.push(init);
    return new Response('Statement HTML', { headers: { 'set-cookie': 'server=kept; Path=/; Secure' } });
  });
  try {
    await writeFile(imported, 'Cookie: clearance=fixture; another=example\n');
    const options = { transport: 'fetch' as const, cookieFile: imported, userAgent: 'Matching browser agent' };
    const session = await HttpSession.open(options, cookiePath, 'https://codeforces.test');
    const first = await session.request(new URL('https://codeforces.test/problem'));
    assert.equal(await first.response.text(), 'Statement HTML');
    assert.equal(calls[0].redirect, 'manual');
    const headers = new Headers(calls[0].headers);
    assert.equal(headers.get('user-agent'), 'Matching browser agent');
    assert.match(headers.get('cookie') ?? '', /clearance=fixture/);
    await writeFile(cookiePath, JSON.stringify(await session.cookies.serialize()));
    const resumed = await HttpSession.open({ transport: 'fetch' }, cookiePath, 'https://codeforces.test');
    await resumed.request(new URL('https://codeforces.test/next'));
    assert.match(new Headers(calls[1].headers).get('cookie') ?? '', /server=kept/);
    assert.equal(await resumed.cookies.getCookieString('https://other.test'), '');
    await writeFile(imported, 'name=value\nUnexpected: header');
    await assert.rejects(HttpSession.open(options, cookiePath, 'https://codeforces.test'), /one Cookie header line/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('native HTTP transport normalizes responses without running a browser', async context => {
  context.mock.method(Impit.prototype, 'fetch', async (_url: URL, init: RequestInit) => {
    assert.equal(init.redirect, 'manual');
    // Let impit set a user agent matching its TLS profile by default.
    assert.equal(new Headers(init.headers).has('user-agent'), false);
    return new Response('<div class="problem-statement">Fixture</div>');
  });
  const session = new HttpSession({ transport: 'impit' });
  const { response } = await session.request(new URL('https://codeforces.test/problem'));
  assert.match(await response.text(), /problem-statement/);
});

test('proxy failures never expose the configured credentials', async context => {
  context.mock.method(Impit.prototype, 'fetch', async () => {
    throw new Error('Proxy error at http://private-user:private-password@localhost:8080');
  });
  const session = new HttpSession({ transport: 'impit', proxyUrl: 'http://private-user:private-password@localhost:8080' });
  await assert.rejects(session.request(new URL('https://codeforces.test/problem')), error => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /configured proxy failed/);
    assert.doesNotMatch(error.message, /private-user|private-password/);
    return true;
  });
  assert.throws(() => new HttpSession({ transport: 'fetch', proxyUrl: 'http://localhost:8080' }), /requires --transport impit/);
  assert.throws(() => new HttpSession({ transport: 'impit', proxyUrl: 'not a url' }), /Invalid proxy URL/);
});
