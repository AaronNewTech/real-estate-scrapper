# Craigslist Real Estate Scraper (Playwright + TypeScript)

A lightweight Playwright + TypeScript scraper for Craigslist housing listings. It extracts listing title, price, location, beds, baths, square footage, listing URL, description, and posted date, and exports results to JSON and CSV files.

## Features

- Search-page scraping with optional detail-page visits
- Pagination, deduplication, retries for flaky navigation
- Normalized numeric fields (priceNum, bedsNum, bathsNum, sqftNum)
- Environment-driven configuration (URL lists, filters, proxy, TLS handling)
- CSV + JSON output per host (e.g. `milwaukee-results.json`, `milwaukee-results.csv`)

## Prerequisites

- Node.js 16+ and npm (or compatible)
- Playwright installed (the project uses Playwright Chromium)

Install dependencies:

    npm install

Install Playwright browsers (if not already installed):

    npx playwright install

## Configuration

Copy `.env.example` to `.env` and edit values as needed:

    cp .env.example .env

Important environment variables (high level):

- LISTING_URLS — comma-separated Craigslist search URLs to scrape.
- VISIT_DETAILS — `true` to open each listing detail page to extract description and post date.
- MAX_RESULTS — target number of listings to collect per host.
- FILTER_KEYWORDS — comma-separated positive keywords to match listings (keywords-only filtering).
- NEGATIVE_KEYWORDS — comma-separated keywords to exclude (veto listings containing these).
- MIN_PRICE / MAX_PRICE — price range filter applied before keyword matching.

Proxy & TLS debugging:

- PLAYWRIGHT_PROXY — optional proxy URL (e.g. `http://127.0.0.1:8080`) to route browser traffic.
- PLAYWRIGHT_PROXY_USERNAME / PLAYWRIGHT_PROXY_PASSWORD — optional basic auth for proxy.
- PLAYWRIGHT_IGNORE_HTTPS_ERRORS — set to `true` for quick local testing when using an intercepting proxy (e.g. mitmproxy). This makes the browser accept proxy-signed certs. NOT recommended for production.
- DISABLE_IMAGES — set to `true` to block image requests (can reduce TLS handshakes and speed up scraping).

Notes on intercepting proxies (mitmproxy):

- For secure long-term testing, import and trust the mitmproxy CA in your OS/browser keychain instead of setting PLAYWRIGHT_IGNORE_HTTPS_ERRORS.
  If you prefer a quick test, set `PLAYWRIGHT_IGNORE_HTTPS_ERRORS=true` to make Chromium accept proxy-signed certs for the run.

## Run

Run the scraper once (reads `.env`):

    npm run run:once

Or run the TypeScript runner directly during development:

    npx ts-node src/index.ts

Output files are written to the workspace root and named like `<host>-results.json` and `<host>-results.csv`.

## Quick smoke test

For a quick test, set `MAX_RESULTS=1` in `.env` and run `npm run run:once`.

## Troubleshooting

- TLS errors when using an intercepting proxy: trust the proxy CA or set `PLAYWRIGHT_IGNORE_HTTPS_ERRORS=true` temporarily.
- Slow runs caused by many external images: set `DISABLE_IMAGES=true` to block images.
- For production or frequent runs, avoid `PLAYWRIGHT_IGNORE_HTTPS_ERRORS=true`; trust the proxy CA instead.

### Mitmproxy on macOS — trust the CA (recommended)

If you use an intercepting proxy such as mitmproxy for local debugging, the safest approach is to import and trust mitmproxy's CA in macOS so Chromium (and other system tooling) will accept proxy-signed certificates.

Steps (macOS):

1. Install mitmproxy (Homebrew):

```bash
brew install mitmproxy
```

2. Start mitmproxy once to generate the CA files (default listen port 8080):

```bash
mitmproxy --listen-port 8080
```

3. Locate the generated CA certificate (by default under your home directory):

```bash
ls -l ~/.mitmproxy/mitmproxy-ca-cert.pem
```

4. Import and trust the certificate in the system keychain (requires sudo). This makes the CA a trusted root for all system apps, including browsers started by Playwright:

```bash
sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain ~/.mitmproxy/mitmproxy-ca-cert.pem
```

Notes:

- Using the System keychain requires admin access. If you prefer to trust only for your user account, import the cert into the login keychain via the Keychain Access GUI (double-click the `.pem` file and add it to "login") and then set the trust settings to "Always Trust." GUI is safer if you don't want system-wide changes.
- After importing, restart any running browsers or Playwright processes so they pick up the new trust anchors.

5. Verify with curl routed through the proxy (example):

```bash
# set proxy envs for the test
export HTTP_PROXY=http://127.0.0.1:8080
export HTTPS_PROXY=http://127.0.0.1:8080

curl -I https://example.com
```

If the certificate is trusted correctly you should not see certificate errors from curl. If you still see errors, double-check the certificate was added to the system/login keychain and set to "Always Trust." Also ensure mitmproxy is running on the port you configured.

6. Verify with Playwright (example `.env` settings):

```text
PLAYWRIGHT_PROXY=http://127.0.0.1:8080
PLAYWRIGHT_IGNORE_HTTPS_ERRORS=false
```

Then run the scraper (try a short smoke test with `MAX_RESULTS=1`). If the CA is trusted you should no longer need `PLAYWRIGHT_IGNORE_HTTPS_ERRORS=true` and TLS errors should be resolved.

Cleanup (remove trust when you no longer need the proxy):

- You can remove the certificate with the Keychain Access GUI (search for "mitmproxy" and delete its cert), or via CLI (use carefully):

```bash
# Example (may require adjusting the certificate name):
sudo security delete-certificate -c mitmproxy /Library/Keychains/System.keychain
```

If the CLI delete command fails, open Keychain Access and remove the certificate manually.
