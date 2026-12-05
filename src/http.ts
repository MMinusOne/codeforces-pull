import { setTimeout as wait } from 'node:timers/promises';

export const userAgent = 'CodeforcesStatementExporter/1.0';

export type RequestResult = { response: Response; url?: URL };
export type RequestTransport = (url: URL) => Promise<RequestResult>;

export class CrawlPaused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CrawlPaused';
  }
}

export class HttpError extends Error {
  constructor(publicStatus: number, url: URL) {
    super(`HTTP ${publicStatus} at ${url}`);
    this.status = publicStatus;
  }
  readonly status: number;
}

type Rule = { allow: boolean; pattern: string };

export function parseRobots(source: string) {
  const groups: { agents: string[]; rules: Rule[] }[] = [];
  let group: (typeof groups)[number] | undefined;
  let readingRules = false;
  for (const line of source.split(/\r?\n/)) {
    const match = /^\s*([\w-]+)\s*:\s*(.*?)\s*(?:#.*)?$/.exec(line);
    if (!match) continue;
    const [, directive, value] = match;
    switch (directive.toLowerCase()) {
      case 'user-agent':
        if (!group || readingRules) {
          group = { agents: [], rules: [] };
          groups.push(group);
        }
        group.agents.push(value.toLowerCase());
        readingRules = false;
        break;
      case 'allow':
      case 'disallow':
        if (group && value) group.rules.push({ allow: directive.toLowerCase() === 'allow', pattern: value });
        readingRules = true;
        break;
    }
  }
  const specific = groups.filter(({ agents }) => agents.includes(userAgent.split('/')[0].toLowerCase()));
  const selected = specific.length ? specific : groups.filter(({ agents }) => agents.includes('*'));
  const rules = selected.flatMap(({ rules }) => rules).map(({ allow, pattern }) => {
    const anchored = pattern.endsWith('$');
    const path = anchored ? pattern.slice(0, -1) : pattern;
    const escaped = path.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    return { allow, length: path.replaceAll('*', '').length, regex: new RegExp(`^${escaped.join('.*')}${anchored ? '$' : ''}`) };
  }).sort((a, b) => b.length - a.length || Number(b.allow) - Number(a.allow));
  return (url: URL) => rules.find(rule => rule.regex.test(url.pathname + url.search))?.allow ?? true;
}

function retryDelay(response: Response | undefined, attempt: number): number {
  const header = response?.headers.get('retry-after');
  const seconds = header && /^\d+$/.test(header) ? Number(header) * 1000 : NaN;
  const date = header ? Date.parse(header) - Date.now() : NaN;
  const fallback = response?.status === 429 ? 15_000 : 3000;
  return Math.max(fallback * 2 ** attempt, Number.isNaN(seconds) ? date || 0 : seconds);
}

export class CodeforcesClient {
  private readonly origin: string;
  private readonly delayMs: number;
  private nextRequestAt = 0;
  private readonly stopSignal = new AbortController();
  private allowed?: (url: URL) => boolean;

  private readonly transport?: RequestTransport;

  constructor(origin: string, delayMs: number, transport?: RequestTransport) {
    this.origin = new URL(origin).origin;
    this.delayMs = delayMs;
    this.transport = transport;
  }

  url(path: string) {
    return new URL(path, this.origin);
  }

  stop(error: Error) {
    this.stopSignal.abort(error);
  }

  async prepare() {
    try {
      const { body } = await this.get('/robots.txt', false);
      this.allowed = parseRobots(body);
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 404) throw error;
    }
  }

  async get(path: string, enforceRobots = true, transport?: RequestTransport): Promise<{ body: string; url: URL }> {
    let url = this.url(path);
    for (let redirects = 0; redirects <= 5; redirects++) {
      if (url.origin !== this.origin) throw new Error(`Redirect left the Codeforces origin: ${url}`);
      if (enforceRobots && this.allowed && !this.allowed(url)) throw new Error(`Excluded by robots.txt: ${url.pathname}`);
      const { response, url: finalUrl } = await this.request(url, transport ?? this.transport);
      if (finalUrl) {
        if (finalUrl.origin !== this.origin || (enforceRobots && this.allowed && !this.allowed(finalUrl))) {
          await response.body?.cancel();
          throw new Error(`Request reached an excluded URL: ${finalUrl}`);
        }
        url = finalUrl;
      }
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        await response.body?.cancel();
        if (!location) throw new Error(`Redirect without a Location at ${url}`);
        url = new URL(location, url);
        continue;
      }
      try {
        if (response.headers.get('cf-mitigated') === 'challenge' || [401, 403].includes(response.status)) {
          throw new CrawlPaused(`Access was blocked (HTTP ${response.status}) at ${url}. ` +
            'Try a configured proxy or supply session cookies with --cookie-file (and the matching --user-agent). ' +
            'Saved files can be reused when access returns.');
        }
        if (!response.ok) throw new HttpError(response.status, url);
        return { body: await response.text(), url };
      } finally {
        if (!response.bodyUsed) await response.body?.cancel();
      }
    }
    throw new Error(`Too many redirects at ${url}`);
  }

  private async request(url: URL, transport?: RequestTransport): Promise<RequestResult> {
    for (let attempt = 0; ; attempt++) {
      // Recheck after each wake-up: another worker may have started or received Retry-After.
      const signal = this.stopSignal.signal;
      signal.throwIfAborted();
      while (this.nextRequestAt > Date.now()) {
        try {
          await wait(this.nextRequestAt - Date.now(), undefined, { signal });
        } catch (error) {
          signal.throwIfAborted();
          throw error;
        }
        signal.throwIfAborted();
      }
      this.nextRequestAt = Date.now() + this.delayMs;
      let response: Response | undefined;
      let finalUrl: URL | undefined;
      let networkError: unknown;
      try {
        if (transport) {
          ({ response, url: finalUrl } = await transport(url));
        } else response = await fetch(url, {
          headers: { 'user-agent': userAgent, 'accept-language': 'en' },
          redirect: 'manual',
          signal: AbortSignal.timeout(45_000),
        });
      } catch (error) {
        if (error instanceof CrawlPaused) throw error;
        networkError = error;
      }
      if (response && (response.headers.get('cf-mitigated') === 'challenge' ||
          ![408, 429, 500, 502, 503, 504].includes(response.status))) return { response, url: finalUrl };
      const delay = retryDelay(response, attempt);
      this.nextRequestAt = Math.max(this.nextRequestAt, Date.now() + delay);
      if (attempt >= 2 || delay > 90_000) {
        await response?.body?.cancel();
        if (response) throw new CrawlPaused(`HTTP ${response.status} at ${url}. Resume after ${new Date(this.nextRequestAt).toISOString()}.`);
        throw new CrawlPaused(`Network request failed at ${url}: ${String((networkError as Error | undefined)?.cause ?? networkError)}`);
      }
      await response?.body?.cancel();
      console.error(`Retrying ${url.pathname} in ${Math.ceil(delay / 1000)}s`);
    }
  }
}
