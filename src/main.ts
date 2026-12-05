import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { runExport } from './export.ts';

function integer(value: string | undefined, fallback: number, minimum: number, name: string) {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed) || parsed < minimum) {
    throw new Error(`--${name} must be a whole number of at least ${minimum}.`);
  }
  return parsed;
}

try {
  const { values } = parseArgs({
    options: {
      output: { type: 'string', default: 'problems' },
      'delay-ms': { type: 'string' },
      limit: { type: 'string' },
      concurrency: { type: 'string' },
      refresh: { type: 'boolean' },
      'problemset-only': { type: 'boolean' },
      transport: { type: 'string', default: 'impit' },
      proxy: { type: 'string' },
      'cookie-file': { type: 'string' },
      'user-agent': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(`Usage: npm start -- [options]
  --output DIRECTORY  Output folder (default: problems)
  --delay-ms NUMBER   Minimum delay between requests (default: 3000, min: 2000)
  --limit NUMBER      Attempt at most this many missing statements
  --concurrency N     Maximum simultaneous statement jobs (default: 6, range: 1–16)
  --refresh           Refresh API catalogs and metadata, reusing saved statements
  --problemset-only   Export the main problemset and acmsguru
  --transport MODE   HTTP client: impit (default) or fetch
  --proxy URL        HTTP/SOCKS proxy (or CODEFORCES_PROXY environment variable)
  --cookie-file FILE Import a Cookie header saved as a text file
  --user-agent TEXT  User agent matching imported session cookies
  --help              Show options`);
  } else {
    if (!['impit', 'fetch'].includes(values.transport)) throw new Error('--transport must be impit or fetch.');
    const summary = await runExport({
      origin: 'https://codeforces.com',
      output: resolve(values.output),
      delayMs: integer(values['delay-ms'], 3000, 2000, 'delay-ms'),
      limit: integer(values.limit, Infinity, 1, 'limit'),
      concurrency: integer(values.concurrency, 6, 1, 'concurrency'),
      refresh: Boolean(values.refresh),
      gym: !values['problemset-only'],
      http: {
        transport: values.transport as 'impit' | 'fetch',
        proxyUrl: values.proxy ?? process.env.CODEFORCES_PROXY,
        cookieFile: values['cookie-file'] ? resolve(values['cookie-file']) : undefined,
        userAgent: values['user-agent'],
      },
    });
    if (summary.stopped || summary.failures.length) process.exitCode = 1;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
