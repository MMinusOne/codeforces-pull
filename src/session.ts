import { readFile } from 'node:fs/promises';
import { Impit } from 'impit';
import { CookieJar } from 'tough-cookie';
import { type RequestResult, userAgent } from './http.ts';

export type SessionOptions = {
  transport: 'impit' | 'fetch';
  proxyUrl?: string;
  cookieFile?: string;
  userAgent?: string;
};

/** HTTP only: no browser process, rendering engine, or JavaScript execution. */
export class HttpSession {
  readonly cookies: CookieJar;
  private readonly options: SessionOptions;
  private readonly client?: Impit;

  constructor(options: SessionOptions, cookies = new CookieJar()) {
    this.options = options;
    this.cookies = cookies;
    if (options.proxyUrl) {
      let proxy: URL;
      try { proxy = new URL(options.proxyUrl); } catch { throw new Error('Invalid proxy URL.'); }
      if (!['http:', 'https:', 'socks4:', 'socks5:'].includes(proxy.protocol)) {
        throw new Error('Proxy must use http://, https://, socks4://, or socks5://.');
      }
      if (options.transport === 'fetch') throw new Error('Proxy support requires --transport impit.');
    }
    if (options.transport === 'impit') {
      try {
        this.client = new Impit({ browser: 'chrome', proxyUrl: options.proxyUrl, followRedirects: false, timeout: 45_000 });
      } catch (error) {
        if (options.proxyUrl) throw new Error('Could not initialize HTTP client. Check proxy configuration.');
        throw error;
      }
    }
  }

  static async open(options: SessionOptions, cookiePath: string, origin: string) {
    let cookies = new CookieJar();
    try {
      cookies = await CookieJar.deserialize(await readFile(cookiePath, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`Could not read HTTP session cookies at ${cookiePath}.`);
    }
    const session = new HttpSession(options, cookies);
    if (options.cookieFile) {
      const header = (await readFile(options.cookieFile, 'utf8')).trim().replace(/^Cookie:\s*/i, '');
      if (!header || /[\r\n]/.test(header)) throw new Error('--cookie-file must contain one Cookie header line.');
      for (const pair of header.split(';')) {
        if (!/^[^=\s;]+\s*=/.test(pair.trim())) throw new Error('Invalid cookie pair in --cookie-file.');
        await cookies.setCookie(`${pair.trim()}; Path=/; Secure`, origin);
      }
    }
    return session;
  }

  async request(url: URL): Promise<RequestResult> {
    const headers: Record<string, string> = { 'accept-language': 'en-US,en;q=0.9' };
    if (this.options.userAgent) headers['user-agent'] = this.options.userAgent;
    else if (!this.client) headers['user-agent'] = userAgent;
    const cookie = await this.cookies.getCookieString(url.href);
    if (cookie) headers.cookie = cookie;
    const init = { headers, redirect: 'manual' as const, signal: AbortSignal.timeout(45_000) };
    let response: Response | Awaited<ReturnType<Impit['fetch']>>;
    try {
      response = this.client ? await this.client.fetch(url, init) : await fetch(url, init);
    } catch (error) {
      if (this.options.proxyUrl) throw new Error('HTTP request through configured proxy failed. Check proxy connectivity and credentials.');
      throw error;
    }
    for (const value of response.headers.getSetCookie()) {
      await this.cookies.setCookie(value, url.href, { ignoreError: true });
    }
    // Normalize the native HTTP client's Response for the existing retry/parser code.
    return { response: new Response(response.body, { status: response.status, headers: response.headers }) };
  }
}
