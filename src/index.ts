import 'dotenv/config';
import { chromium, type Page } from 'playwright';
import { scrape, type Listing } from './scraper';
import { writeFileSync } from 'fs';

/**
 * main()
 *
 * Entrypoint for the scraper CLI. Reads environment variables, launches a
 * single Chromium instance (optionally routed through a proxy), and runs the
 * search scraper for each configured URL. Results are written to per-host
 * JSON and CSV files.
 *
 * Configuration is driven entirely by environment variables (see `.env`).
 */
async function main() {
  const urlsEnv = process.env.LISTING_URLS;
  const timeout = Number(process.env.SELECTOR_TIMEOUT_MS || '10000');
  const visitDetails =
    (process.env.VISIT_DETAILS || 'false').toLowerCase() === 'true';
  const maxResults = Number(process.env.MAX_RESULTS || '20');

  let urls: string[] = [];
  if (urlsEnv) {
    urls = urlsEnv
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  } else {
    urls = Object.keys(process.env)
      .filter((k) => k.endsWith('_LISTING_URL'))
      .map((k) => process.env[k] as string)
      .filter(Boolean)
      .map((s) => s.trim());
    if (urls.length === 0 && process.env.LISTING_URL)
      urls = [process.env.LISTING_URL.trim()];
    if (urls.length === 0 && process.env.URL) urls = [process.env.URL.trim()];
  }

  console.log('Parsed URLs to scrape:', urls);

  if (urls.length === 0) {
    console.error(
      'Please set LISTING_URLS or LISTING_URL in your .env (see .env.example)',
    );
    process.exit(1);
  }

  const proxyServer =
    process.env.PLAYWRIGHT_PROXY || process.env.PROXY_URL || '';
  const proxyUsername =
    process.env.PLAYWRIGHT_PROXY_USERNAME || process.env.PROXY_USERNAME || '';
  const proxyPassword =
    process.env.PLAYWRIGHT_PROXY_PASSWORD || process.env.PROXY_PASSWORD || '';

  // Decide whether the browser should ignore TLS certificate errors.
  // For local debugging with an intercepting proxy (mitmproxy) it's common to
  // either trust the proxy's CA in the OS or run the browser with
  // ignoreHTTPSErrors enabled. The env var PLAYWRIGHT_IGNORE_HTTPS_ERRORS
  // can override the automatic default.
  const ignoreHttpsEnv = process.env.PLAYWRIGHT_IGNORE_HTTPS_ERRORS;
  let ignoreHTTPSErrors = false;
  if (typeof ignoreHttpsEnv === 'string') {
    ignoreHTTPSErrors = ignoreHttpsEnv.toLowerCase() === 'true';
  } else if (proxyServer) {
    // sensible default when a proxy is configured for local testing
    ignoreHTTPSErrors = true;
  }

  const launchOpts: any = { headless: true };
  if (proxyServer) {
    // Configure Playwright to use the provided proxy server and optional
    // credentials. We mask credentials when logging.
    launchOpts.proxy = { server: proxyServer };
    if (proxyUsername) launchOpts.proxy.username = proxyUsername;
    if (proxyPassword) launchOpts.proxy.password = proxyPassword;
    console.log(
      'Using proxy for browser:',
      proxyServer.replace(/:(.*)@/, ':***@'),
    );
  }

  if (ignoreHTTPSErrors) {
    // When ignoring HTTPS errors, also pass the Chromium flag so the
    // browser process accepts proxy-presented certificates for many hosts.
    launchOpts.args = Array.isArray(launchOpts.args) ? launchOpts.args : [];
    if (!launchOpts.args.includes('--ignore-certificate-errors')) {
      launchOpts.args.push('--ignore-certificate-errors');
    }
    console.log('Launching browser with --ignore-certificate-errors');
  }

  const browser = await chromium.launch(launchOpts as any);
  // Create a single context and reuse a single page for sequential scraping
  // runs. Reusing a context/page keeps memory and resource usage lower.
  const context = await browser.newContext({ ignoreHTTPSErrors });
  const page = await context.newPage();

  // Optionally block image requests to reduce TLS handshakes and speed up
  // scraping. Useful when an intercepting proxy causes many image handshake
  // failures or slowdowns. Enable with DISABLE_IMAGES=true in `.env`.
  const disableImages =
    (process.env.DISABLE_IMAGES || 'false').toLowerCase() === 'true';
  if (disableImages) {
    try {
      await page.route('**/*', (route) => {
        const req = route.request();
        if (req.resourceType() === 'image') route.abort();
        else route.continue();
      });
      console.log('Image requests will be blocked (DISABLE_IMAGES=true)');
    } catch (e) {
      console.warn('Failed to set image-blocking route:', String(e));
    }
  }

  /**
   * runForUrl(page, url, ...)
   *
   * Runs the scraper for a single search/listing URL, writes the raw JSON
   * results to `<host>-results.json` and a CSV export to `<host>-results.csv`.
   * Errors are captured to a timestamped `error-*.json` file.
   *
   * @param page - Playwright page used for navigation and scraping (reused)
   * @param url - The Craigslist search URL to scrape
   * @param timeout - Selector / navigation timeout in milliseconds
   * @param visitDetails - Whether to open each listing detail page
   * @param maxResults - Max number of listings to collect for this URL
   * @returns An object with the source URL and the primary JSON filename, or an error
   */
  async function runForUrl(
    page: Page,
    url: string,
    timeout: number,
    visitDetails: boolean,
    maxResults: number,
  ) {
    console.log(`Running scraper for: ${url}`);
    try {
      const data = await scrape(page, url, timeout, visitDetails, maxResults);

      let host = 'results';
      try {
        const u = new URL(url);
        host = u.hostname.split('.')[0] || u.hostname;
        host = host.replace(/[^a-z0-9_-]/gi, '-').toLowerCase();
      } catch (e) {
        host = `results-${Date.now()}`;
      }

      const filename = `${host}-results.json`;
      writeFileSync(filename, JSON.stringify(data, null, 2));
      console.log(`Wrote ${filename}`);

      try {
        const items: Listing[] = Array.isArray(data) ? data : [data];
        const headers = [
          'title',
          'price',
          'priceNum',
          'address',
          'beds',
          'bedsNum',
          'baths',
          'bathsNum',
          'sqft',
          'sqftNum',
          'url',
          'postDate',
          'description',
        ];
        const csvRows = items.map((it) =>
          headers
            .map((h) => {
              const v = (it as any)[h];
              const s = v === null || v === undefined ? '' : String(v);
              const esc = s.replace(/"/g, '""');
              return `"${esc}"`;
            })
            .join(','),
        );
        const csv = `${headers.join(',')}\n${csvRows.join('\n')}`;
        const csvFilename = `${host}-results.csv`;
        writeFileSync(csvFilename, csv);
        console.log(`Wrote ${csvFilename}`);
      } catch (e) {
        console.warn('Failed to write CSV for', filename, String(e));
      }
      return { url, filename };
    } catch (err) {
      console.error(`Scrape failed for ${url}:`, err);
      const filename = `error-${Date.now()}.json`;
      writeFileSync(
        filename,
        JSON.stringify({ url, error: String(err) }, null, 2),
      );
      return { url, filename, error: String(err) };
    }
  }

  try {
    // We intentionally run the URLs sequentially (await inside the loop)
    // so the same browser context and page can be reused for each run.
    // This reduces memory usage and avoids concurrent navigation issues
    // against the same Playwright page instance.
    /* eslint-disable-next-line no-await-in-loop */
    for (const u of urls) {
      await runForUrl(page, u, timeout, visitDetails, maxResults);
    }
  } finally {
    await browser.close();
  }
}

main();
