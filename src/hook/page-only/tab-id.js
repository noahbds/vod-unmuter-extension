// Page only. Id of this tab, shared with the copies of the hook in its player
// workers (prepended to their code, see hook-page.js) and with ui.js.
// Imported first by hook-page.js, so it is set before hook/base/hook-state.js reads it.
globalThis.__vodUnmuterTab = globalThis.__vodUnmuterTab || Math.random().toString(36).slice(2, 10);
