// Loaded through NODE_OPTIONS into every process the tests start, including
// processes those processes start. It removes the real `fetch`, so a test
// that forgets its fake provider fails loudly instead of reaching a live API.
// A test's own fake is loaded after this file and replaces it.
globalThis.fetch = async (url) => {
  throw new Error(`TEST BUG: a real network request was attempted (${String(url).split("?")[0]}). Load a fake fetch preload.`);
};
