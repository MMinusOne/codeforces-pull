# Codeforces problem exporter

This TypeScript project writes one JSON file per Codeforces problem, such as `problems/4A.json`. It saves the API problem object with its original field names, the accompanying solve statistics when available, the problem URL, and `problemHTML`.

## Run

Requires Node.js 24 or newer. The exporter uses the Codeforces API for metadata, `impit` for lightweight HTTP requests with browser-style TLS, and LinkeDOM to extract statement HTML. It does not install or run a browser.

```sh
npm install
npm start -- --limit 5
npm start
```

The default run exports the main problemset and acmsguru, then attempts problems from finished Gym contests that expose their problem list through the public API. Coverage is limited to sources the API can enumerate and statement pages the site makes accessible. Private contests, group problems, and standalone EDU lessons are outside this export. An accessible API record can still point to a missing or restricted statement.

| Command | Result |
| --- | --- |
| `npm start -- --limit 5` | Try up to five statements that are missing from `problems/`. |
| `npm start -- --problemset-only` | Export the main problemset and acmsguru. |
| `npm start -- --refresh` | Discover newly listed problems and update metadata while reusing saved statements. |
| `npm start -- --output my-problems` | Write to an alternate folder. |
| `npm start -- --delay-ms 6000` | Increase the minimum delay between requests. |
| `npm start -- --concurrency 4` | Process up to four statements at once. The default is 6, and 1 restores serial processing. |
| `npm start -- --transport fetch --limit 1` | Use Node's original HTTP client instead of `impit`. |
| `npm start -- --proxy http://localhost:8080 --limit 1` | Route API, robots, and statement requests through your HTTP/SOCKS proxy. |
| `npm start -- --cookie-file cookies.txt --user-agent "YOUR_USER_AGENT" --limit 1` | Import a valid session's Cookie header and use its matching user agent. |
| `npm test` | Run the local fixture tests. |

Progress appears automatically for each catalog and Gym contest. The terminal shows the number processed, percentage, and counts of newly saved, reused, and failed statements. Redirected output gets periodic progress lines. The percentage covers the whole current catalog, so a run using `--limit` can finish below 100%.

After Ctrl+C or a crash, rerun the command with the same output directory. The exporter reads each completed JSON file from disk and counts it as reused. Missing or incomplete statements are fetched again. Each completed file is committed independently, so resume works even if the process stopped before writing its run report. Cached API results are reused unless you pass `--refresh`. Use one exporter process per output directory. At the default three seconds per request, 10,000 statement requests alone take about 8 hours and 20 minutes. Gym discovery and backoff can add to that.

## If access is blocked

The API and statement pages have separate access behavior: a successful API catalog download does not mean statement pages will accept Node's default HTTP client. The default client now uses browser-style TLS/HTTP requests through [impit](https://github.com/apify/impit). This avoids downloading Chromium while addressing differences in the network fingerprint. Increasing the delay alone cannot fix a block on the first statement request.

Start with `npm start -- --limit 1`. Cookies set by the server are automatically retained in `problems.state/cookies.json` (or `<output>.state/cookies.json`) and reused across runs. If access remains blocked, you can supply your own proxy using `--proxy` or the `CODEFORCES_PROXY` environment variable. Proxy URLs support HTTP, HTTPS, SOCKS4, and SOCKS5, with credentials in the URL when needed. Use the environment variable for private proxy URLs; proxy errors are redacted before logging. Proxy support requires the default `impit` transport.

You can also import valid cookies from your own browser session: copy the Codeforces request's `Cookie` header value into a local text file (one line, such as `name=value; other=value`), then pass `--cookie-file cookies.txt --user-agent "the user agent from that same request"`. The `Cookie:` prefix is optional. Use the same network/proxy as the session where applicable, since clearance cookies may be tied to an IP and user agent. Keep cookie files private. This accepts a raw Cookie header, not a Netscape cookie export or browser-extension JSON.

The HTTP client does not execute page JavaScript or solve CAPTCHAs. If Codeforces presents a challenge, queued requests stop and downloads already in flight can finish. Workers share the same session and proxy.

On PowerShell systems that block unsigned npm scripts, use `npm.cmd` in place of `npm`.

## Output

- Main problem filenames use the contest ID plus the problem index, such as `4A.json` or `1976D.json`. The same convention gives `99999100.json` for acmsguru problem 100.
- The full API problem object is copied as top-level fields. Extra fields include `id`, `source`, `url`, `statementUrl`, `solvedCount`, `problemStatistics`, and `problemHTML`. Optional API fields such as `rating` appear when Codeforces provides them. Gym solve counts are generally unavailable.
- `problemHTML` is the outer HTML for `.problem-statement`, including the header, problem text, input and output descriptions, examples, and notes when present. Relative image and link URLs become absolute. Math markup is preserved as supplied, and image files are referenced by URL.
- `problems.state/last-run.json` records the run counts, any missing statements, and the reason for a pause. Files in `problems/` are written only after the statement is extracted. The CLI exits with code 1 if the report contains errors or the run stops on a block.

All workers share the request start interval set by `--delay-ms` and the cooldown after a retryable error. Concurrency helps when a response takes longer than the start interval. Catalog discovery stays sequential. The exporter checks `robots.txt` and honors `Retry-After`. The default client uses its Chrome request profile. `--transport fetch` uses the exporter user agent, and `--user-agent` overrides either setting.

## Run on GitHub for free

Repository: https://github.com/MMinusOne/codeforces-pull

Open Actions, select **Export Codeforces problems**, then **Run workflow**. It uses a standard Ubuntu runner in this public repository and six statement workers. Choose how many missing statements to attempt (default 3,000). Each batch of 100 attempts commits the completed JSON files to `problems/`. Start another run to continue from those files. The workflow stops if access is blocked, retaining the last committed batch. API caches are reused within a run and refreshed on the first batch when selected.

The workflow is manual and refuses to run in a private repository, to avoid consuming paid runner minutes. Standard GitHub-hosted runners are free for public repositories. Each hosted job has a six-hour maximum, so this workflow stops starting batches after four and a half hours. See [GitHub billing](https://docs.github.com/en/actions/concepts/billing-and-usage) and [Actions limits](https://docs.github.com/en/actions/reference/limits).

Pull the actual JSON files to this project with:

```sh
npm run pull
```

Or clone the repository on another computer:

```sh
git clone https://github.com/MMinusOne/codeforces-pull.git
```

The downloaded files are under `problems/`. API state and session cookies stay out of Git. One export workflow runs at a time. If another commit changes the same problem while an export runs, its checkpoint push can require resolving a Git conflict. GitHub-hosted IPs can still receive Codeforces access blocks, which are reported in the Actions logs.

If hosted runners are blocked, run `npm run export:github` on your PC. It uses the working local HTTP client, exports with six workers, and pushes completed JSON files to GitHub after every batch of 100 attempts. It stops after up to 3,000 attempts or after four and a half hours before starting another batch. Set `EXPORT_LIMIT` to change the attempt limit. This uses your PC for fetching and the public repository for durable storage and sharing.
