// Environment for every process a test starts.
//
// - NODE_OPTIONS loads no-network.mjs, which removes the real `fetch` from the
//   process and from anything it starts in turn.
// - Provider settings and API key variables from the developer's own shell
//   are blanked, so they cannot change what a test does or be sent anywhere.
import { PROVIDERS } from "../../bin/providers/index.mjs";

export const NO_NETWORK = `--import=${new URL("./no-network.mjs", import.meta.url).href}`;

const BLANK = Object.fromEntries([
  "AUTOGLOT_API_KEY", "AUTOGLOT_PROVIDER", "AUTOGLOT_MODEL", "AUTOGLOT_BASE_URL",
  "AUTOGLOT_INPUT_API_KEY", "AUTOGLOT_INPUT_ANTHROPIC_API_KEY", "AUTOGLOT_INPUT_MODEL", "AUTOGLOT_INPUT_PROVIDER",
  "AUTOGLOT_INPUT_BASE_URL", "AUTOGLOT_SOURCE", "AUTOGLOT_MESSAGES_DIR", "AUTOGLOT_LOCK_FILE", "AUTOGLOT_CONFIG", "AUTOGLOT_FILES",
  "AUTOGLOT_PACKAGE_VERSION",
  ...Object.values(PROVIDERS).flatMap((def) => [...def.keyEnv, ...(def.keyLookup ?? [])]),
].map((name) => [name, ""]));

export function safeEnv(extra = {}) {
  return { ...process.env, ...BLANK, ...extra, NODE_OPTIONS: NO_NETWORK };
}
