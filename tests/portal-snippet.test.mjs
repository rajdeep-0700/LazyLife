import test from 'node:test';
import assert from 'node:assert/strict';

import { bookmarkletHref } from '../src/portal/snippet.ts';

test('a bookmarklet href decodes back to the exact script', () => {
  const snippet = "alert('100% done #1');";
  const href = bookmarkletHref(snippet);

  assert.equal(href.startsWith('javascript:'), true);
  assert.equal(decodeURIComponent(href.slice('javascript:'.length)), snippet);
});

test('characters that would break the URL are encoded, not left raw', () => {
  const snippet = 'const n = part.length % 4; // # fragment';
  const href = bookmarkletHref(snippet);
  const payload = href.slice('javascript:'.length);

  assert.equal(payload.includes('#'), false, 'a raw # would turn the rest into a fragment');
  assert.equal(payload.includes('"'), false, 'the href is embedded in a double-quoted attribute');
  assert.equal(payload.includes(' '), false, 'raw spaces are not safe in a URL');
  assert.equal(decodeURIComponent(payload), snippet);
});

test('the real capture script survives the round trip', () => {
  const snippet = [
    '(async () => {',
    "  const match = value.match(/eyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+/);",
    "  if (!/(^|\\.)jiit\\.ac\\.in$/.test(location.hostname)) return;",
    '})();',
  ].join('\n');

  const href = bookmarkletHref(snippet);
  assert.equal(decodeURIComponent(href.slice('javascript:'.length)), snippet);
});
