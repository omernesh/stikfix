import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageProblem, enterReviewError } from '../page-help.js';

test('apps are fine, browser pages and stores are not', () => {
  for (const url of ['http://localhost:3000/', 'https://example.com/a', 'file:///tmp/a.html']) assert.equal(pageProblem(url), null, url);
  for (const url of [undefined, '', 'chrome://extensions', 'edge://newtab', 'about:blank', 'chrome-extension://abc/welcome.html', 'devtools://x']) {
    assert.match(pageProblem(url) ?? '', /does not work on browser pages\. Open your app first/, url);
  }
  assert.match(pageProblem('https://chromewebstore.google.com/detail/x') ?? '', /does not allow extensions on this page/);
  assert.match(pageProblem('https://microsoftedge.microsoft.com/addons/x') ?? '', /does not allow/);
});

test('the browser\'s own errors never reach the user', () => {
  assert.match(enterReviewError('Error: Cannot access a chrome:// URL', 'chrome://newtab/'), /browser pages/);
  assert.match(enterReviewError('Error: Cannot access contents of url "file:///a.html".', 'file:///a.html'), /Allow access to file URLs/);
  assert.match(enterReviewError('Error: Cannot access contents of the page.', 'https://example.com/'), /Reload the page/);
  assert.equal(enterReviewError('Host is on fire', 'https://example.com/'), 'Host is on fire');
});
