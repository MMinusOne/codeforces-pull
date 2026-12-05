import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { runExport } from '../src/export.ts';
import { parseRobots } from '../src/http.ts';
import { selectStatement } from '../src/statement.ts';

test('statement pool overlaps work, bounds active requests, and shares one attempt limit', async context => {
  const progress: string[] = [];
  context.mock.method(console, 'log', (message: string) => { progress.push(message); });
  const root = await mkdtemp(join(tmpdir(), 'codeforces-pool-'));
  const problems = ['A', 'B', 'C', 'D', 'E'].map(index => ({ contestId: 1, index, name: index, tags: [] }));
  let active = 0;
  let peak = 0;
  const started: string[] = [];
  context.mock.method(globalThis, 'fetch', async (url: URL) => {
    if (url.pathname === '/robots.txt') return new Response('');
    if (url.pathname === '/api/problemset.problems') {
      return Response.json({ status: 'OK', result: { problems, problemStatistics: [] } });
    }
    started.push(url.pathname);
    peak = Math.max(peak, ++active);
    await wait(60);
    active--;
    return new Response('<div class="problem-statement">Fixture</div>');
  });
  try {
    const result = await runExport({ output: join(root, 'problems'), origin: 'https://codeforces.test',
      delayMs: 0, limit: 4, refresh: false, gym: false, concurrency: 2 });
    assert.equal(peak, 2);
    assert.equal(started.length, 4);
    assert.equal(new Set(started).size, 4);
    assert.equal(result.saved, 4);
    assert.equal(result.limited, true);
    assert.equal(result.stopped, null);
    assert.ok(progress.some(line => line.includes('0/5 processed (0%)')));
    assert.ok(progress.some(line => line.includes('4/5 processed (80%)  4 saved | 0 reused | 0 failed')));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('robots combines wildcard groups and chooses the most specific rule', () => {
  const allowed = parseRobots('User-agent: *\nAllow: /\nUser-agent: AnotherBot\nDisallow: /\n' +
    'User-agent: *\nDisallow: /contest\nAllow: /contest/public$ # exact\nDisallow: */submission/*');
  const check = (path: string) => allowed(new URL(path, 'https://example.test'));
  assert.equal(check('/problemset/problem/4/A'), true);
  assert.equal(check('/contest/4/problem/A'), false);
  assert.equal(check('/contest/public'), true);
  assert.equal(check('/contest/public?a=b'), false);
  assert.equal(check('/gym/1/submission/5'), false);
});

test('challenge and missing statement pages produce no statement HTML', () => {
  const url = new URL('https://codeforces.test/problem');
  assert.deepEqual(selectStatement('<title>Just a moment...</title><div class="problem-statement">Blocked</div>', url),
    { problemHTML: null, challenge: true });
  assert.deepEqual(selectStatement('<p>Missing</p>', url), { problemHTML: null, challenge: false });
});

test('export writes statement files, reuses them, and records blocked runs', async (context) => {
  const progress: string[] = [];
  context.mock.method(console, 'log', (message: string) => { progress.push(message); });
  const root = await mkdtemp(join(tmpdir(), 'codeforces-export-test-'));
  const requests: string[] = [];
  let block = false;
  let rating = 800;
  const origin = 'https://codeforces.test';
  const sourceHTML = '<!doctype html><title>Fixture</title><aside>Navigation</aside>' +
    '<div class="problem-statement"><p>Given $$$x$$$.</p><img src="/figure.png" onerror="bad()">' +
    '<div class="sample-test"><pre>42</pre></div><script>throw Error()</script></div>';
  context.mock.method(globalThis, 'fetch', async (input: URL) => {
    const path = input.pathname + input.search;
    requests.push(path);
    const json = (result: unknown) => Response.json({ status: 'OK', result });
    switch (path) {
      case '/robots.txt': return new Response('User-agent: *\nDisallow: /contest\n');
      case '/api/problemset.problems':
        return json({
          problems: [{ contestId: 4, index: 'A', name: 'Fixture', tags: ['math'], rating, customApiField: true }],
          problemStatistics: [{ contestId: 4, index: 'A', solvedCount: 42 }],
        });
      case '/api/problemset.problems?problemsetName=acmsguru':
        return json({ problems: [{ problemsetName: 'acmsguru', index: '100', name: 'Fixture 2', tags: [] }],
          problemStatistics: [{ index: '100', solvedCount: 7 }] });
      case '/api/contest.list?gym=true': return json([{ id: 100001, phase: 'FINISHED' }]);
      case '/api/contest.standings?contestId=100001&from=1&count=1':
        return json({ problems: [{ index: 'B', name: 'Fixture 3', tags: [] }] });
      case '/problemset/problem/4/A?locale=en':
      case '/problemsets/acmsguru/problem/99999/100?locale=en':
      case '/gym/100001/problem/B?locale=en':
        return block ? new Response('Forbidden', { status: 403 }) : new Response(sourceHTML);
      default: return new Response('Missing', { status: 404 });
    }
  });
  try {
    const output = join(root, 'problems');
    const options = { origin, output, delayMs: 0, limit: Infinity, refresh: false, gym: true };
    const first = await runExport({ ...options, limit: 1 });
    assert.equal(first.stopped, null);
    assert.equal(first.saved, 1);
    assert.equal(first.limited, true);

    // A killed process may have committed a statement without writing its run report.
    await rm(join(output + '.state', 'last-run.json'));
    await writeFile(join(output, '99999100.json'), '{"problemHTML":');
    const restartOffset = requests.length;
    const second = await runExport(options);
    assert.equal(second.stopped, null);
    assert.equal(second.saved, 2);
    assert.equal(second.reused, 1);
    assert.ok(progress.some(line => line.includes('1/1 processed (100%)  0 saved | 1 reused | 0 failed')));
    assert.deepEqual(second.failures, []);
    assert.deepEqual((await readdir(output)).sort(), ['100001B.json', '4A.json', '99999100.json']);
    assert.equal(requests.filter(path => path === '/problemset/problem/4/A?locale=en').length, 1);
    assert.ok(!requests.slice(restartOffset).includes('/api/problemset.problems'));
    assert.ok(requests.slice(restartOffset).includes('/problemsets/acmsguru/problem/99999/100?locale=en'));

    rating = 900;
    const refreshed = await runExport({ ...options, refresh: true });
    assert.equal(refreshed.reused, 3);
    const data = JSON.parse(await readFile(join(output, '4A.json'), 'utf8'));
    assert.equal(data.rating, 900);
    assert.equal(data.solvedCount, 42);
    assert.equal(data.customApiField, true);
    assert.equal(data.url, `${origin}/problemset/problem/4/A`);
    assert.match(data.problemHTML, /class="problem-statement"/);
    assert.match(data.problemHTML, /\$\$\$x\$\$\$/);
    assert.match(data.problemHTML, /<pre>42<\/pre>/);
    assert.ok(data.problemHTML.includes(`src="${origin}/figure.png"`));
    assert.doesNotMatch(data.problemHTML, /Navigation|onerror|<script/);
    assert.equal(requests.includes('/figure.png'), false);

    block = true;
    const blocked = await runExport({ ...options, output: join(root, 'blocked') });
    assert.match(blocked.stopped ?? '', /Access was blocked/);
    assert.deepEqual(await readdir(join(root, 'blocked')), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
