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
 * The capture script for a logged-in portal tab.
 *
 * It runs the portal calls *in the browser*, because Cloudflare's edge cannot
 * open a connection to port 6011 (it answers 522), and because keeping the
 * calls here means the session token never leaves the tab. It posts the raw
 * successful responses; the Worker parses them with the same code the tests
 * cover.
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
    "  const clean = (v) => String(v == null ? '' : v).trim().replace(/^\"+|\"+$/g, '').trim();",
    "  let instituteid = clean(sessionStorage.getItem('instituteid')) || clean(localStorage.getItem('instituteid'));",
    // The portal sometimes stores this as JSON or inside a JSON blob, so fall
    // back to reading it out of any stored value instead of failing.
    "  if (instituteid.startsWith('{')) {",
    "    try { instituteid = clean(JSON.parse(instituteid).instituteid); } catch (error) { instituteid = ''; }",
    '  }',
    '  if (!instituteid) {',
    '    for (const value of Object.values(all)) {',
    '      const m = value.match(/"instituteid"\\s*:\\s*"?([A-Za-z0-9_-]+)/i);',
    '      if (m) { instituteid = m[1]; break; }',
    '    }',
    '  }',
    "  if (!instituteid) { alert('LazyLife: portal institute id missing.'); return; }",
    '  if (best.exp && best.exp * 1000 < Date.now()) {',
    "    alert('LazyLife: this portal session has expired. Log in again, then click the bookmark.');",
    '    return;',
    '  }',
    '',
    "  const api = '/StudentPortalAPI';",
    "  const auth = { 'content-type': 'application/json', authorization: 'Bearer ' + best.token };",
    '  const call = async (route, body) => {',
    '    const response = await fetch(api + route, {',
    "      method: 'POST',",
    "      credentials: 'same-origin',",
    '      headers: auth,',
    '      body: JSON.stringify(body),',
    '    });',
    '    const text = await response.text();',
    '    let json = null;',
    '    try { json = JSON.parse(text); } catch (error) { json = null; }',
    '    if (!json || !json.status || json.status.responseStatus !== \'Success\') {',
    '      const errors = json && json.status && Array.isArray(json.status.errors) ? json.status.errors : [];',
    "      const why = errors.length ? errors[0] : (json && json.message) || ('HTTP ' + response.status);",
    "      throw new Error(route.split('/').pop() + ': ' + why);",
    '    }',
    '    return json;',
    '  };',
    '',
    '  try {',
    "    const info = await call('/StudentClassAttendance/getstudentInforegistrationforattendence', { instituteid });",
    '    const header = info.response && info.response.headerlist && info.response.headerlist[0];',
    '    const sem = info.response && info.response.semlist && info.response.semlist[0];',
    "    if (!header || !sem) throw new Error('the portal returned no semester');",
    "    const detail = await call('/StudentClassAttendance/getstudentattendancedetail', {",
    '      instituteid,',
    '      stynumber: header.stynumber,',
    '      registrationid: sem.registrationid,',
    '      registrationcode: sem.registrationcode,',
    '    });',
    '    const list = (detail.response && detail.response.studentattendancelist) || [];',
    '    const percentages = {};',
    '    for (const subject of list) {',
    "      for (const field of ['Lsubjectcomponentid', 'Tsubjectcomponentid', 'Psubjectcomponentid']) {",
    '        const componentid = subject[field];',
    '        if (!componentid) continue;',
    // Component ids identify the component type, not one subject, so the
    // subject id has to be part of the key or every theory subject collides.
    "        percentages[String(subject.subjectid || '') + '|' + componentid] = await call('/StudentClassAttendance/getstudentsubjectpersentage', {",
    '          instituteid,',
    '          subjectid: subject.subjectid,',
    '          registrationid: sem.registrationid,',
    '          cmpidkey: [{ subjectcomponentid: componentid }],',
    '          subjectcode: subject.individualsubjectcode,',
    '          registrationcode: sem.registrationcode,',
    '        });',
    '      }',
    '    }',
    '    const saved = await fetch(HOOK, {',
    "      method: 'POST',",
    "      headers: { 'content-type': 'text/plain' },",
    '      body: JSON.stringify({ info, detail, percentages }),',
    '    });',
    '    const data = await saved.json().catch(() => ({}));',
    "    alert(data.ok ? 'LazyLife: attendance saved (' + data.subjects + ' subjects).' : 'LazyLife: ' + (data.error || 'sync failed'));",
    '  } catch (error) {',
    "    const why = error && error.message ? error.message : 'the portal request failed';",
    "    alert('LazyLife: ' + why + '. Nothing was saved.');",
    '  }',
    '})();',
  ].join('\n');
}
