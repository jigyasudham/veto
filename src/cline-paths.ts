// Where Cline keeps its files. The CLI, the VS Code extension and the JetBrains
// plugin all resolve these the same way (sdk/packages/shared/src/storage/paths.ts
// in cline/cline), including the environment overrides, so Veto does too.

import { homedir } from 'node:os';
import { join } from 'node:path';

const set = (v: string | undefined): string | null => v?.trim() || null;

/** ~/.cline: rules and skills. */
export function clineDir(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): string {
  return set(env.CLINE_DIR) ?? join(home, '.cline');
}

/** ~/.cline/data: settings and sessions. */
export function clineDataDir(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): string {
  return set(env.CLINE_DATA_DIR) ?? join(clineDir(home, env), 'data');
}

export function clineMcpSettingsPath(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): string {
  return set(env.CLINE_MCP_SETTINGS_PATH) ?? join(clineDataDir(home, env), 'settings', 'cline_mcp_settings.json');
}
