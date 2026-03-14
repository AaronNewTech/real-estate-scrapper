import { Page } from 'playwright';

/**
 * retryAsync(fn, retries, delayMs)
 *
 * Lightweight retry helper used to make navigation and network operations
 * more resilient to transient failures. It calls the provided async function
 * and retries it up to `retries` times with an increasing backoff delay.
 *
 * Note: this function intentionally awaits inside a loop to keep attempts
 * serial and deterministic. If your linter flags `no-await-in-loop` you can
 * allow it for this file or add a targeted disable where appropriate.
 */
async function retryAsync<T>(
  fn: () => Promise<T>,
  retries = 2,
  delayMs = 1000,
): Promise<T> {
  let attempt = 0;
  /* eslint-disable no-constant-condition */
  while (true) {
    try {
      /* eslint-disable-next-line no-await-in-loop */
      return await fn();
    } catch (e) {
      if (attempt >= retries) throw e;
      attempt += 1;
      /* eslint-disable-next-line no-await-in-loop */
      await new Promise((r) => setTimeout(r, delayMs * attempt));
    }
  }
}

/**
 * Listing
 *
 * Minimal shape used by the scraper to represent a property listing. Numeric
 * fields ending in `Num` are parsed/normalized values or null when absent.
 */
export type Listing = {
  entryNumber?: number;
  title?: string;
  price?: string;
  address?: string;
  beds?: string;
  baths?: string;
  sqft?: string;
  url: string;
  postDate?: string;
  description?: string;
  priceNum?: number | null;
  bedsNum?: number | null;
  bathsNum?: number | null;
  sqftNum?: number | null;
};

/**
 * scrapeListing(page, url)
 *
 * Scrapes a single Craigslist detail page to extract title, price, address and
 * quick facts (beds/baths/sqft) when available. This is a forgiving extractor
 * that returns undefined for missing fields rather than throwing.
 */
export async function scrapeListing(
  page: Page,
  url: string,
  timeout = 10000,
): Promise<Listing> {
  await retryAsync(() => page.goto(url, { waitUntil: 'domcontentloaded' }));

  const waitFor = (selector: string) =>
    page.waitForSelector(selector, { timeout }).catch(() => null);

  const titleSel = 'h1';
  const priceSel = '[data-testid="price"]';
  const addrSel = '[data-testid="home-details-summary-headline"]';

  const [titleEl, priceEl, addrEl] = await Promise.all([
    waitFor(titleSel),
    waitFor(priceSel),
    waitFor(addrSel),
  ]);

  const title = titleEl ? (await titleEl.innerText()).trim() : undefined;
  const price = priceEl ? (await priceEl.innerText()).trim() : undefined;
  const address = addrEl ? (await addrEl.innerText()).trim() : undefined;

  let beds, baths, sqft;
  try {
    const texts = await page
      .locator('[data-testid="home-details-summary-fact"]')
      .allInnerTexts();
    for (const t of texts) {
      if (
        t.toLowerCase().includes('bd') ||
        t.toLowerCase().includes('bed') ||
        t.toLowerCase().includes('br')
      )
        beds = t;
      if (t.toLowerCase().includes('ba') || t.toLowerCase().includes('bath'))
        baths = t;
      if (t.toLowerCase().includes('sqft')) sqft = t;
    }
  } catch (e) {}

  return { url, title, price, address, beds, baths, sqft };
}

/**
 * scrape(page, url, ...)
 *
 * High-level scraper that detects Craigslist search pages and iterates
 * result rows. It optionally visits detail pages to enrich results. The
 * function applies basic filtering (price range and keyword matching) and
 * returns an array of `Listing` objects.
 */
export async function scrape(
  page: Page,
  url: string,
  timeout = 10000,
  visitDetails = false,
  maxResults = 5,
): Promise<Listing | Listing[]> {
  const minPrice = Number(process.env.MIN_PRICE || '50000');
  const maxPrice = Number(process.env.MAX_PRICE || '250000');
  const keywords = (process.env.FILTER_KEYWORDS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const negativeKeywords = (process.env.NEGATIVE_KEYWORDS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  // parsePriceToNumber: extract the first integer-like token from a string
  function parsePriceToNumber(p?: string): number | null {
    if (!p) return null;
    const m = p.match(/\d[\d,]*/);
    if (!m) return null;
    return Number(m[0].replace(/,/g, ''));
  }

  // parseBeds: robustly extract bedroom counts, including multi-unit patterns
  function parseBeds(b?: string): number | null {
    if (!b) return null;
    const s = b.toLowerCase();
    const explicit = s.match(/(\d+)\s*(?:br|bd|bed|beds|bedroom|bedrooms)\b/);
    if (explicit) return parseInt(explicit[1], 10);
    const multiRe = /(?:(\d+)\s*\/\s*\d+)/g;
    let m: RegExpExecArray | null;
    let sum = 0;
    let foundMulti = false;
    while ((m = multiRe.exec(s)) !== null) {
      foundMulti = true;
      sum += parseInt(m[1], 10);
    }
    if (foundMulti) return sum || null;
    const standalone = s.match(/(\d+)(?!\s*(?:ft|sq|sqft)\b)/);
    if (standalone) return parseInt(standalone[1], 10);
    const wordMap: Record<string, number> = {
      one: 1,
      two: 2,
      three: 3,
      four: 4,
      five: 5,
      six: 6,
      seven: 7,
      eight: 8,
      nine: 9,
    };
    for (const [word, val] of Object.entries(wordMap)) {
      if (new RegExp(`\\b${word}\\b`).test(s)) return val;
    }
    return null;
  }

  // parseBaths: extract integer/decimal baths
  function parseBaths(b?: string): number | null {
    if (!b) return null;
    const s = b.toLowerCase();
    const explicit = s.match(/(\d+(?:\.\d+)?)\s*(?:ba|bath|baths)\b/);
    if (explicit) return parseFloat(explicit[1]);
    const standalone = s.match(/(\d+(?:\.\d+)?)(?!\s*(?:ft|sq|sqft)\b)/);
    if (standalone) return parseFloat(standalone[1]);
    return null;
  }

  // parseSqft: extract square-foot numbers
  function parseSqft(s?: string): number | null {
    if (!s) return null;
    const str = s.toLowerCase();
    const explicit = str.match(/(\d[\d,]*)\s*(?:sq\.?\s*ft|sqft|ft2|ft)\b/);
    if (explicit) return parseInt(explicit[1].replace(/,/g, ''), 10);
    const fallback = str.match(/(\d[\d,]{2,})/);
    if (fallback) return parseInt(fallback[1].replace(/,/g, ''), 10);
    return null;
  }

  // matchesCriteria: simple price + keyword (and negative keyword) filter
  function matchesCriteria(item: Listing): boolean {
    const priceNum = parsePriceToNumber(item.price);
    if (priceNum !== null) {
      if (priceNum < minPrice || priceNum > maxPrice) return false;
    }
    const haystack = (
      (item.title || '') +
      ' ' +
      (item.description || '') +
      ' ' +
      (item.address || '')
    ).toLowerCase();
    if (negativeKeywords.length > 0) {
      const hasNegative = negativeKeywords.some((k) => haystack.includes(k));
      if (hasNegative) return false;
    }
    if (keywords.length > 0) {
      const found = keywords.some((k) => haystack.includes(k));
      if (!found) return false;
    }
    return true;
  }

  const u = new URL(url);
  if (
    u.hostname.includes('craigslist.org') &&
    u.pathname.includes('/search/')
  ) {
    const results: Listing[] = [];
    const seen = new Set<string>();
    let nextPageUrl: string | null = url;
    const maxPages = Number(process.env.MAX_PAGES || '10');
    let pagesVisited = 0;

    /* eslint-disable-next-line no-await-in-loop */
    while (
      nextPageUrl &&
      results.length < maxResults &&
      pagesVisited < maxPages
    ) {
      pagesVisited += 1;
      await retryAsync(() =>
        page.goto(nextPageUrl as string, { waitUntil: 'domcontentloaded' }),
      );

      const rows = page.locator('div.cl-search-result, li.result-row');
      await rows
        .first()
        .waitFor({ timeout })
        .catch(() => {});

      const totalRows = await rows.count();

      for (let i = 0; i < totalRows && results.length < maxResults; i++) {
        const row = page.locator('div.cl-search-result, li.result-row').nth(i);
        let href: string | undefined;
        try {
          href =
            (await row
              .locator('a.posting-title, a.result-title, a.main.singleton')
              .first()
              .getAttribute('href')) || undefined;
        } catch (e) {
          console.log(`Skipping row ${i} on page (no href / timeout)`);
          continue;
        }
        if (href && !href.startsWith('http'))
          href = new URL(href, nextPageUrl).toString();
        const idMatch = href ? href.match(/\/(\d+)\.html/) : null;
        const idKey = idMatch ? idMatch[1] : href || `row-${pagesVisited}-${i}`;
        if (seen.has(idKey)) continue;
        seen.add(idKey);

        const title =
          (
            await row
              .locator('a.posting-title .label, a.result-title')
              .allInnerTexts()
          )
            .join(' ')
            .trim() || undefined;
        const price =
          (await row.locator('span.priceinfo, .result-price').allInnerTexts())
            .join(' ')
            .trim() || undefined;
        const location =
          (
            await row
              .locator('span.result-location, .result-hood')
              .allInnerTexts()
          )
            .join(' ')
            .trim() || undefined;
        const beds =
          (await row.locator('span.post-bedrooms').allInnerTexts())
            .join(' ')
            .trim() || undefined;
        const sqft =
          (await row.locator('span.post-sqft').allInnerTexts())
            .join(' ')
            .trim() || undefined;

        const item: Listing = {
          entryNumber: results.length + 1,
          url: href || nextPageUrl,
          title,
          price,
          address: location,
          beds,
          baths: undefined,
          sqft,
        };

        if (visitDetails && href) {
          try {
            await retryAsync(() =>
              page.goto(href as string, { waitUntil: 'domcontentloaded' }),
            );

            const desc =
              (await page.locator('#postingbody, .postingbody').allInnerTexts())
                .join('\n')
                .trim() || undefined;

            let postDate: string | undefined;
            try {
              postDate =
                (await page
                  .locator('.postinginfo time')
                  .first()
                  .getAttribute('datetime')) ||
                (await page.locator('time').first().getAttribute('datetime')) ||
                (await page
                  .locator('.postinginfo time')
                  .first()
                  .innerText()
                  .catch(() => '')) ||
                undefined;
            } catch (e) {
              postDate = undefined;
            }

            const detailPrice =
              (await page.locator('span.price').allInnerTexts())
                .join(' ')
                .trim() || undefined;
            const detailTitle =
              (await page.locator('#titletextonly').allInnerTexts())
                .join(' ')
                .trim() || undefined;
            const housingText =
              (await page.locator('span.housing').allInnerTexts())
                .join(' ')
                .trim() || undefined;

            if (housingText) {
              const bedsMatch = housingText.match(/(\d+)\s*br/);
              const sqftMatch = housingText.match(/(\d[\d,]*)\s*ft/);
              if (bedsMatch) item.beds = bedsMatch[1];
              if (sqftMatch) item.sqft = sqftMatch[1].replace(/,/g, '');
            }

            const bodyText = (
              await page.locator('body').innerText()
            ).toLowerCase();
            const bathsMatch = bodyText.match(/(\d+(?:\.\d+)?)\s*(ba|bath)/);
            const baths = bathsMatch ? bathsMatch[1] : undefined;
            if (baths) item.baths = baths;

            if (desc) item.description = desc;
            if (postDate) item.postDate = postDate;
            if (detailPrice) item.price = detailPrice;
            if (detailTitle) item.title = detailTitle;
          } catch (e) {
            console.log(`Detail visit failed for ${href}: ${String(e)}`);
          }
          await retryAsync(() =>
            page.goto(nextPageUrl as string, { waitUntil: 'domcontentloaded' }),
          );
        }

        item.priceNum = parsePriceToNumber(item.price ?? undefined);
        item.bedsNum = parseBeds(item.beds ?? undefined);
        if (item.bedsNum === null) {
          item.bedsNum = parseBeds(item.description ?? item.title ?? undefined);
        }

        item.bathsNum = parseBaths(item.baths ?? undefined);
        if (item.bathsNum === null) {
          item.bathsNum = parseBaths(
            item.description ?? item.title ?? undefined,
          );
        }

        item.sqftNum = parseSqft(item.sqft ?? undefined);
        if (item.sqftNum === null) {
          item.sqftNum = parseSqft(item.description ?? item.title ?? undefined);
        }

        if (matchesCriteria(item)) {
          results.push(item);
        } else {
          console.log(
            `Skipping item (did not match filters): ${item.url} — price=${item.price}`,
          );
        }
      }

      try {
        const nextLink = page
          .locator('a.button.next, a.next, a[rel="next"], a[title="next page"]')
          .first();
        const href = (await nextLink.getAttribute('href')) || null;
        if (href) {
          nextPageUrl = href.startsWith('http')
            ? href
            : new URL(href, nextPageUrl).toString();
        } else {
          nextPageUrl = null;
        }
      } catch (e) {
        nextPageUrl = null;
      }
    }

    return results;
  }

  return scrapeListing(page, url, timeout);
}
