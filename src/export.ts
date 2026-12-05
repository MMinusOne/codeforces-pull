import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { CodeforcesClient, CrawlPaused } from './http.ts';
import { selectStatement } from './statement.ts';
import { HttpSession, type SessionOptions } from './session.ts';

import { entry, entriesFromCatalog, type Problem, type Catalog, type GymContest, type Entry } from './catalog.ts';

type Failure = { target: string; error: string };


class ApiError extends Error {}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function readJson<T>(path: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T;
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function saveJson(path: string, value: unknown) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

export type ExportOptions = {
  origin: string;
  output: string;
  delayMs: number;
  limit: number;
  concurrency?: number;
  refresh: boolean;
  gym: boolean;
  http?: SessionOptions;
};

export async function runExport(options: ExportOptions) {
  const { output } = options;
  const concurrency = options.concurrency ?? 6;
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 16) {
    throw new Error('--concurrency must be a whole number from 1 to 16.');
  }
  const state = `${output}.state`;
  await mkdir(output, { recursive: true });
  await mkdir(state, { recursive: true });
  const session = options.http ? await HttpSession.open(options.http, join(state, 'cookies.json'), options.origin) : undefined;
  const client = new CodeforcesClient(options.origin, options.delayMs, session ? url => session.request(url) : undefined);
  const seen = new Map<string, string>();
  const failures: Failure[] = [];
  const totals = { discovered: 0, saved: 0, reused: 0, attempted: 0 };
  let limited = false;
  let stopped: string | null = null;

  async function api<T>(cacheName: string, path: string, decode: (value: T) => T): Promise<T> {
    const file = join(state, `${cacheName}.json`);
    if (!options.refresh) {
      const cached = await readJson<T>(file);
      if (cached) return decode(cached);
    }
    const { body, url } = await client.get(path);
    let envelope: { status: string; result?: T; comment?: string };
    try {
      envelope = JSON.parse(body);
      if (!envelope || typeof envelope.status !== 'string') throw new Error('Unexpected API response format');
    } catch {
      if (/just a moment|verify you are human|challenge-form/i.test(body)) {
        throw new CrawlPaused(`A challenge page was returned at ${url}.`);
      }
      throw new Error(`Invalid JSON response at ${url}`);
    }
    if (envelope.status !== 'OK' || envelope.result === undefined) {
      if (/limit exceeded|too many requests/i.test(envelope.comment ?? '')) {
        throw new CrawlPaused(`Codeforces API rate limit at ${url}.`);
      }
      throw new ApiError(envelope.comment ?? `API request failed at ${url}`);
    }
    const result = decode(envelope.result);
    await saveJson(file, result);
    return result;
  }

  async function exportEntries(label: string, entries: Entry[]) {
    const queue = entries.values();
    let fatal: Error | undefined;
    const initialSaved = totals.saved;
    const initialReused = totals.reused;
    const initialFailures = failures.length;
    let duplicates = 0;
    let lastUpdate = -Infinity;

    function showProgress(final = false) {
      const terminal = process.stdout.isTTY;
      const now = performance.now();
      if (!final && now - lastUpdate < (terminal ? 200 : 10_000)) return;
      lastUpdate = now;
      const saved = totals.saved - initialSaved;
      const reused = totals.reused - initialReused;
      const failed = failures.length - initialFailures;
      const processed = saved + reused + failed + duplicates;
      const percent = entries.length ? Math.floor(processed * 100 / entries.length) : 100;
      const line = `${label}  ${processed}/${entries.length} processed (${percent}%)  ` +
        `${saved} saved | ${reused} reused | ${failed} failed` +
        (duplicates ? ` | ${duplicates} duplicate` : '');
      if (terminal) {
        process.stdout.cursorTo(0);
        process.stdout.clearLine(0);
        process.stdout.write(line.slice(0, Math.max(1, process.stdout.columns - 1)) + (final ? '\n' : ''));
      } else {
        console.log(line);
      }
    }
    showProgress();
    async function worker() {
      for (const item of queue) {
        if (fatal || limited) return;
        await exportOne(item);
        showProgress();
      }
    }
    async function exportOne({ id, source, path, problem, problemStatistics }: Entry) {
      const previous = seen.get(id.toUpperCase());
      if (previous === path) {
        duplicates++;
        return;
      }
      if (previous) throw new Error(`Filename collision for ${id}: ${previous}, ${path}`);
      seen.set(id.toUpperCase(), path);
      totals.discovered++;
      const file = join(output, `${id}.json`);
      const url = client.url(path);
      const metadata = { ...problem, id, source, url: url.href, solvedCount: problemStatistics?.solvedCount ?? null, problemStatistics };
      const existing = await readJson<Record<string, unknown>>(file);
      if (existing?.id === id && existing.url === url.href && typeof existing.problemHTML === 'string' &&
          existing.problemHTML.includes('problem-statement')) {
        const { problemHTML, statementUrl, ...oldMetadata } = existing;
        if (!isDeepStrictEqual(oldMetadata, metadata)) await saveJson(file, { ...metadata, statementUrl, problemHTML });
        totals.reused++;
        return;
      }
      if (fatal) return;
      if (totals.attempted >= options.limit) {
        limited = true;
        return;
      }
      totals.attempted++;
      let statement: { body: string; url: URL };
      try {
        statement = await client.get(`${path}?locale=en`);
      } catch (error) {
        if (fatal || error instanceof CrawlPaused) throw error;
        failures.push({ target: url.href, error: errorText(error) });
        return;
      }
      const { problemHTML, challenge } = selectStatement(statement.body, statement.url);
      if (challenge) throw new CrawlPaused(`A challenge page was returned at ${statement.url}.`);
      if (!problemHTML) {
        failures.push({ target: url.href, error: 'The page has no nonempty .problem-statement.' });
        return;
      }
      await saveJson(file, { ...metadata, statementUrl: statement.url.href, problemHTML });
      totals.saved++;
    }
    const workers = Array.from({ length: Math.min(concurrency, entries.length) }, async () => {
      try {
        await worker();
      } catch (error) {
        fatal ??= error instanceof Error ? error : new Error(String(error));
        client.stop(fatal);
      }
    });
    await Promise.all(workers);
    showProgress(true);
    if (fatal) throw fatal;
  }

  try {
    await client.prepare();
    for (const source of ['problemset', 'acmsguru'] as const) {
      const path = source === 'problemset' ? '/api/problemset.problems' : '/api/problemset.problems?problemsetName=acmsguru';
      let results: Entry[];
      try {
        const catalog = await api<Catalog>(source, path, value => { entriesFromCatalog(value, source); return value; });
        results = entriesFromCatalog(catalog, source);
      } catch (error) {
        if (source === 'problemset' || error instanceof CrawlPaused) throw error;
        failures.push({ target: source, error: errorText(error) });
        continue;
      }
      console.log(`${source}: ${results.length} problems in the API catalog.`);
      await exportEntries(source, results);
      if (limited) break;
    }

    if (options.gym && !limited) {
      const gyms = await api<GymContest[]>('gym', '/api/contest.list?gym=true', value => {
        if (!Array.isArray(value)) throw new Error('Invalid Gym contest list.');
        return value;
      });
      console.log(`Gym: checking finished contests from ${gyms.length} listings.`);
      for (const gym of gyms) {
        if (gym.phase !== 'FINISHED') continue;
        if (!Number.isSafeInteger(gym.id) || gym.id <= 0) throw new Error('Invalid Gym contest ID.');
        const path = `/api/contest.standings?contestId=${gym.id}&from=1&count=1`;
        let contest: { problems: Problem[] };
        try {
          contest = await api(`gym-${gym.id}`, path, (value: { problems: Problem[] }) => {
            if (!Array.isArray(value.problems)) throw new Error(`Invalid standings for Gym ${gym.id}.`);
            return { problems: value.problems };
          });
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          failures.push({ target: `gym/${gym.id}`, error: errorText(error) });
          continue;
        }
        await exportEntries(`Gym ${gym.id}`, contest.problems.map(problem => entry(problem, 'gym', null, gym.id)));
        if (limited) break;
      }
    }
  } catch (error) {
    stopped = errorText(error);
    console.error(stopped);
  } finally {
    try {
      if (session) await saveJson(join(state, 'cookies.json'), await session.cookies.serialize());
    } catch (error) {
      stopped ??= `Could not save HTTP session cookies: ${errorText(error)}`;
      console.error(stopped);
    }
  }
  const summary = { ...totals, gym: options.gym, limited, stopped, failures, runFinishedAt: new Date().toISOString() };
  await saveJson(join(state, 'last-run.json'), summary);
  console.log(`Saved ${totals.saved}, reused ${totals.reused}, recorded ${failures.length} failures.`);
  return summary;
}
