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
