/** What the popup says about pages where stikfix cannot work. Pure, for tests. */

const BROWSER_PAGE = 'stikfix does not work on browser pages. Open your app first, then click stikfix again.';

/** Browsers let no extension into their own store. */
const STORES = [/^https:\/\/chromewebstore\.google\.com\//, /^https:\/\/chrome\.google\.com\/webstore/, /^https:\/\/microsoftedge\.microsoft\.com\/addons/, /^https:\/\/addons\.mozilla\.org\//];

/** Null when stikfix can work on the page. */
export function pageProblem(url: string | undefined): string | null {
  if (!url || !/^(https?|file):/i.test(url)) return BROWSER_PAGE;
  if (STORES.some((store) => store.test(url))) {
    return 'The browser does not allow extensions on this page. Open your app first, then click stikfix again.';
  }
  return null;
}

/** A failed "Enter Review Mode" in plain words; an unknown error stays as it is. */
export function enterReviewError(error: string, url: string | undefined): string {
  if (!/cannot access|cannot be scripted|missing host permission|gallery/i.test(error)) return error;
  if (/^file:/i.test(url ?? '')) {
    return 'To use stikfix on files, open its details on the browser\'s extensions page and turn on "Allow access to file URLs".';
  }
  return pageProblem(url) ?? 'The browser does not let stikfix into this page. Reload the page, then try again.';
}
