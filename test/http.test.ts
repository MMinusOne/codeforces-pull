import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CodeforcesClient, CrawlPaused } from '../src/http.ts';

test('concurrent requests share one start interval', async () => {
  const starts: number[] = [];
  const client = new CodeforcesClient('https://codeforces.test', 20, async () => {
    starts.push(Date.now());
    return { response: new Response('ok') };
  });
  await Promise.all(['/a', '/b', '/c'].map(path => client.get(path)));
  assert.ok(starts[1] - starts[0] >= 19);
  assert.ok(starts[2] - starts[1] >= 19);
});

test('HTTP transport uses the shared client and preserves its final URL', async context => {
  context.mock.method(globalThis, 'fetch', async () => new Response('User-agent: *\nDisallow: /private'));
  const client = new CodeforcesClient('https://codeforces.test', 0);
  await client.prepare();
  let calls = 0;
  const transport = async () => {
    calls++;
    return { response: new Response('Rendered statement'), url: client.url('/public?locale=en') };
  };
  const result = await client.get('/problem', true, transport);
  assert.equal(result.body, 'Rendered statement');
  assert.equal(result.url.href, 'https://codeforces.test/public?locale=en');
  await assert.rejects(client.get('/private', true, transport), /Excluded by robots/);
  assert.equal(calls, 1);
  await assert.rejects(client.get('/problem', true, async () => ({
    response: new Response('Blocked redirect'), url: client.url('/private'),
  })), /excluded URL/);
});

test('transport failures that request a pause are not retried', async () => {
  const client = new CodeforcesClient('https://codeforces.test', 0);
  let calls = 0;
  await assert.rejects(client.get('/problem', true, async () => {
    calls++;
    throw new CrawlPaused('Transport unavailable');
  }), /Transport unavailable/);
  assert.equal(calls, 1);
});

test('challenge responses pause without being exported', async () => {
  const client = new CodeforcesClient('https://codeforces.test', 0);
  await assert.rejects(client.get('/problem', true, async () => ({
    response: new Response('Challenge', { status: 403, headers: { 'cf-mitigated': 'challenge' } }),
  })), /Access was blocked \(HTTP 403\)/);
});
