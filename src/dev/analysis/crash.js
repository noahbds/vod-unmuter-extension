/**
 * Dev version. Pure: what an uncaught error was, and where.
 *
 * Requests that fail are not crashes: a page whose fetch the extension wraps
 * shows the extension's name on every failed request of Twitch's own.
 */
const NETWORK = /failed to fetch|networkerror|load failed|aborted|AbortError/i;

/**
 * `ev`: the 'error' event, or null (a failed promise). Returns { message,
 * file, line, stack } or null when it isn't worth noting.
 */
export function crashOf(error, ev) {
  const message =
    error && error.message
      ? `${error.name || 'Error'}: ${error.message}`
      : String((ev && ev.message) || error || 'unknown error');
  if (NETWORK.test(message) || (error && error.name === 'AbortError')) return null;
  const stack = String((error && error.stack) || '');
  const m = /((?:blob:|https?:|(?:chrome|moz|safari-web)-extension:)[^\s()]+?):(\d+):(\d+)/.exec(stack);
  return {
    message: message.slice(0, 400),
    file: m ? m[1] : (ev && ev.filename) || '',
    line: m ? +m[2] : (ev && ev.lineno) || 0,
    stack: stack.slice(0, 3000),
  };
}
