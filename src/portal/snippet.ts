/**
 * Turn the capture script into a `javascript:` URL, so it can be dragged to a
 * bookmarks bar once and then clicked while the portal tab is open.
 *
 * The script is percent-encoded because browsers decode the payload of a
 * `javascript:` URL before running it. Raw `%`, `#` or spaces inside the script
 * would otherwise be reinterpreted by the URL parser and corrupt it silently.
 */
export function bookmarkletHref(snippet: string): string {
  return `javascript:${encodeURIComponent(snippet)}`;
}

/**
 * The one-tap capture script for a logged-in portal tab. Built server-side so
 * the hook URL (and its secret) never has to be typed or stored on the client.
 */
export function portalSnippet(hookUrl: string): string {
  return [
    '(async () => {',
    `  const HOOK = '${hookUrl}';`,
    "  if (!/(^|\\.)jiit\\.ac\\.in$/.test(location.hostname)) {",
    "    alert('LazyLife: open the JIIT portal in this tab, then run this again.');",
    '    return;',
    '  }',
    '  const all = {};',
    "  for (const [label, store] of [['local', localStorage], ['session', sessionStorage]]) {",
    '    for (let i = 0; i < store.length; i += 1) {',
    '      const key = store.key(i);',
    "      all[label + ':' + key] = store.getItem(key) || '';",
    '    }',
    '  }',
    '  let best = null;',
    '  for (const value of Object.values(all)) {',
    '    const match = value.match(/eyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+/);',
    '    if (!match) continue;',
    '    let exp = 0;',
    '    try {',
    "      const part = match[0].split('.')[1].replace(/-/g, '+').replace(/_/g, '/');",
    "      const padded = part + '='.repeat((4 - (part.length % 4)) % 4);",
    '      exp = JSON.parse(atob(padded)).exp || 0;',
    '    } catch (error) { exp = 0; }',
    '    if (!best || exp > best.exp) best = { token: match[0], exp };',
    '  }',
    "  if (!best) { alert('LazyLife: no portal token found. Log in to the portal first.'); return; }",
    '  const clean = (v) => String(v == null ? \'\' : v).trim().replace(/^"+|"+$/g, \'\').trim();',
    "  let instituteid = clean(sessionStorage.getItem('instituteid')) || clean(localStorage.getItem('instituteid'));",
    // The portal sometimes stores this as JSON or inside a JSON blob, so fall
    // back to reading it out of any stored value instead of failing.
    '  if (instituteid.startsWith(\'{\')) {',
    '    try { instituteid = clean(JSON.parse(instituteid).instituteid); } catch (error) { instituteid = \'\'; }',
    '  }',
    '  if (!instituteid) {',
    '    for (const value of Object.values(all)) {',
    '      const m = value.match(/"instituteid"\\s*:\\s*"?([A-Za-z0-9_-]+)/i);',
    '      if (m) { instituteid = m[1]; break; }',
    '    }',
    '  }',
    "  if (!instituteid) { alert('LazyLife: portal institute id missing.'); return; }",
    '  try {',
    '    const response = await fetch(HOOK, {',
    "      method: 'POST',",
    "      headers: { 'content-type': 'text/plain' },",
    '      body: JSON.stringify({ token: best.token, instituteid }),',
    '    });',
    '    const data = await response.json().catch(() => ({}));',
    "    alert(data.ok ? 'LazyLife: attendance saved (' + data.subjects + ' subjects).' : 'LazyLife: ' + (data.error || 'sync failed'));",
    '  } catch (error) {',
    '    // The portal CSP can block cross-origin fetch; fall back to a form POST',
    '    // that lands on the result page in a new tab.',
    "    const form = document.createElement('form');",
    "    form.method = 'POST';",
    '    form.action = HOOK;',
    "    form.target = '_blank';",
    '    for (const [name, value] of Object.entries({ token: best.token, instituteid })) {',
    "      const input = document.createElement('input');",
    "      input.type = 'hidden';",
    '      input.name = name;',
    '      input.value = value;',
    '      form.appendChild(input);',
    '    }',
    '    document.body.appendChild(form);',
    '    form.submit();',
    '    form.remove();',
    '  }',
    '})();',
  ].join('\n');
}
