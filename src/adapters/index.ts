// Handoff engine — platform detection, session save+switch, continue restore

import { buildEntry, getRateStatus, trackRequest } from '../router/rate-monitor.js';
import { snippets } from '../cli/connect.js';
import { serverEntry } from '../cli/hosts.js';
import { clientSlug } from '../host.js';
import { saveSession, listSessions, restoreSession, resolveSessionId } from '../memory/local.js';
import type { Platform } from '../router/rate-monitor.js';

export type HandoffResult = {
  session_id: string;
  saved_at: string;
  from_platform: Platform;
  to_platform: Platform;
  reason: string;
  rate_status: ReturnType<typeof getRateStatus>;
  instructions: string;
  one_liner: string;
};

export type ContinueResult = {
  found: boolean;
  session_id?: string;
  platform?: string;
  active_client?: string;
  summary?: string;
  context?: unknown;
  task_state?: unknown;
  next_action?: string;
  project_dir?: string;
  token_count?: number;
  message: string;
  restored_at: string;
};

export type SetupPlatform = Platform | 'windsurf' | 'zed' | 'amazonq' | 'copilot' | 'jetbrains' | 'custom';

export type PlatformSetupResult = {
  platform: SetupPlatform;
  mcp_config: object;
  setup_steps: string[];
  rate_limit_signals: string[];
  continue_command: string;
  notes: string[];
};

// ─── Handoff ──────────────────────────────────────────────────────────────────

export function handoff(options: {
  summary?: string;
  context?: string;
  task_state?: string;
  from_platform?: Platform;
  to_platform?: Platform;
  token_count?: number;
  project_dir?: string;
}): HandoffResult {
  const rateStatus = getRateStatus();
  const from: Platform = options.from_platform ?? 'claude';

  // Pick the best available target platform
  const to: Platform = options.to_platform ?? selectTarget(from, rateStatus);

  // Not rateStatus[from]: an app added with `veto connect` has no row there.
  const fromStatus = buildEntry(from);
  const reason = fromStatus.status === 'critical'
    ? `${from} is at ${fromStatus.used_percent}% of daily limit`
    : fromStatus.status === 'warning'
    ? `${from} is at ${fromStatus.used_percent}% — switching proactively`
    : 'Manual platform switch requested';

  const { session_id, saved_at } = saveSession({
    platform: from,
    summary: options.summary ?? `Session handed off from ${from} to ${to}`,
    context: options.context,
    task_state: options.task_state,
    token_count: options.token_count ?? 0,
    project_dir: options.project_dir,
  });

  const instructions = buildInstructions(session_id, from, to);
  const one_liner = `Session saved (${session_id.slice(0, 8)}…). On ${to}: call veto_continue`;

  return {
    session_id,
    saved_at,
    from_platform: from,
    to_platform: to,
    reason,
    rate_status: rateStatus,
    instructions,
    one_liner,
  };
}

// ─── Continue ─────────────────────────────────────────────────────────────────

export function continueSession(sessionId?: string, active_client?: string): ContinueResult {
  const now = new Date().toISOString();

  if (sessionId) {
    // A unique prefix is enough (listings show 8 characters).
    const resolved = resolveSessionId(sessionId);
    if (resolved.kind === 'ambiguous') {
      const options = resolved.matches.map(m => `${m.id} (${m.created_at}, ${m.platform})`).join('; ');
      return { found: false, message: `"${sessionId}" matches more than one session — use more characters: ${options}`, restored_at: now };
    }
    const result = resolved.kind === 'found' ? restoreSession(resolved.id, active_client) : { found: false as const };
    if (!result.found || !result.session) {
      return { found: false, message: `No session found with ID: ${sessionId}`, restored_at: now };
    }
    return buildContinueResult(result.session, now);
  }

  // No ID given — find the most recent session
  const sessions = listSessions(1);
  if (sessions.length === 0) {
    return {
      found: false,
      message: 'No saved sessions found. Save a session first with veto_handoff or veto_session_save.',
      restored_at: now,
    };
  }

  const result = restoreSession(sessions[0].id, active_client);
  if (!result.found || !result.session) {
    return { found: false, message: 'Could not restore the most recent session.', restored_at: now };
  }

  return buildContinueResult(result.session, now);
}

function buildContinueResult(session: ReturnType<typeof listSessions>[0], now: string): ContinueResult {
  let context: unknown = null;
  let task_state: unknown = null;
  let next_action: string | undefined;

  try {
    context = session.context ? JSON.parse(session.context) : null;
  } catch { context = session.context; }

  try {
    let ts: unknown = session.task_state ? JSON.parse(session.task_state) : null;
    // saveSession double-stringifies when given a pre-serialised string — unwrap if needed
    if (typeof ts === 'string') { try { ts = JSON.parse(ts); } catch { /* keep as string */ } }
    task_state = ts;
    if (ts && typeof ts === 'object' && 'nextAction' in ts) {
      next_action = String((ts as Record<string, unknown>)['nextAction']);
    }
  } catch { task_state = session.task_state; }

  // created_at, not started_at: an in-place save rewrites created_at, so it is
  // when the session was last saved. started_at never moves after the first save.
  // platform is the AI that saved last (updateSession), so this names who left off.
  const message = [
    `Session restored from ${session.platform} (saved ${session.created_at.slice(0, 16)}).`,
    session.summary ? `\nSummary: ${session.summary}` : '',
    next_action ? `\nNext action: ${next_action}` : '',
    `\nContinue exactly where you left off. Nothing needs to be re-explained.`,
  ].filter(Boolean).join('');

  return {
    found: true,
    session_id: session.id,
    platform: session.platform,
    active_client: session.active_client ?? undefined,
    summary: session.summary ?? undefined,
    context,
    task_state,
    next_action,
    project_dir: session.project_dir ?? undefined,
    token_count: session.token_count,
    message,
    restored_at: now,
  };
}

/** A restored session as veto_continue returns it: the message, then the session as JSON. `extra` is appended. */
export function continueText(result: ContinueResult, extra: Record<string, unknown> = {}): string {
  return result.message + '\n\n' + JSON.stringify({
    session_id: result.session_id,
    saved_by: result.platform,
    active_client: result.active_client ?? result.platform,
    summary: result.summary,
    context: result.context,
    task_state: result.task_state,
    next_action: result.next_action,
    project_dir: result.project_dir,
    token_count: result.token_count,
    restored_at: result.restored_at,
    ...extra,
  }, null, 2);
}

// ─── Platform Setup ───────────────────────────────────────────────────────────

export function getPlatformSetup(platform: SetupPlatform, vetoServerPath: string, appName?: string): PlatformSetupResult {
  const mcpEntry = { command: 'npx', args: ['-y', '--package', '@jigyasudham/veto@latest', 'veto-server'] };

  // ── Windsurf ────────────────────────────────────────────────────────────────
  if (platform === 'windsurf') {
    return {
      platform,
      mcp_config: { mcpServers: { veto: mcpEntry }, config_path: '~/.codeium/windsurf/mcp_config.json' },
      setup_steps: [
        '1. Run: npx @jigyasudham/veto init  (auto-writes ~/.codeium/windsurf/mcp_config.json)',
        '2. Fully restart Windsurf (quit and reopen)',
        '3. Verify: call veto_status in Windsurf — should return { "status": "running" }',
        'Tip: Windsurf also reads ~/.codeium/windsurf/rules/veto.md written by veto init.',
      ],
      rate_limit_signals: ['rate limit', 'too many requests', '429', 'quota exceeded'],
      continue_command: 'veto_continue',
      notes: [
        'Windsurf uses mcpServers format in ~/.codeium/windsurf/mcp_config.json.',
        'Veto init writes both the config file and ~/.codeium/windsurf/rules/veto.md automatically.',
        'All veto_* tools work identically in Windsurf as in Claude Code.',
      ],
    };
  }

  // ── Zed ─────────────────────────────────────────────────────────────────────
  if (platform === 'zed') {
    const zedSettingsPath = process.platform === 'win32'
      ? '%APPDATA%\\Zed\\settings.json'
      : '~/.config/zed/settings.json';
    return {
      platform,
      mcp_config: { context_servers: { veto: mcpEntry }, config_path: zedSettingsPath },
      setup_steps: [
        '1. Run: npx @jigyasudham/veto init  (auto-writes context_servers entry to Zed settings.json)',
        '2. Fully restart Zed',
        '3. Verify: call veto_status — should return { "status": "running" }',
        `Zed config path: ${zedSettingsPath}`,
      ],
      rate_limit_signals: ['rate limit', 'too many requests', '429', 'quota exceeded'],
      continue_command: 'veto_continue',
      notes: [
        'Zed uses "context_servers" (not "mcpServers") as the JSON key.',
        'veto init detects Zed automatically and writes the correct format.',
        'Zed AI features require a Pro subscription — MCP tools are only available in AI-enabled sessions.',
      ],
    };
  }

  // ── Amazon Q ────────────────────────────────────────────────────────────────
  if (platform === 'amazonq') {
    return {
      platform,
      mcp_config: {
        mcpServers: { veto: mcpEntry },
        global_config_path: '~/.aws/amazonq/mcp.json',
        project_config_path: '.amazonq/mcp.json',
      },
      setup_steps: [
        '1. Create ~/.aws/amazonq/mcp.json (global) or .amazonq/mcp.json (project-local):',
        '   { "mcpServers": { "veto": { "command": "npx", "args": ["-y", "--package", "@jigyasudham/veto@latest", "veto-server"] } } }',
        '2. Restart Amazon Q Developer (VS Code extension or CLI)',
        '3. Verify: call veto_status — should return { "status": "running" }',
        'Tip: project-local .amazonq/mcp.json takes precedence over global ~/.aws/amazonq/mcp.json.',
      ],
      rate_limit_signals: ['throttling', 'service quota', 'rate limit', 'too many requests', '429'],
      continue_command: 'veto_continue',
      notes: [
        'Amazon Q supports both global (~/.aws/amazonq/mcp.json) and project-local (.amazonq/mcp.json) configs.',
        'Amazon Q Developer requires an AWS Builder ID or IAM Identity Center account.',
        'veto init does not yet auto-configure Amazon Q — write the config file manually per the steps above.',
      ],
    };
  }

  // ── Copilot ─────────────────────────────────────────────────────────────────
  if (platform === 'copilot') {
    return {
      platform,
      mcp_config: { mcpServers: { veto: mcpEntry }, config_path: '.github/copilot/mcp.json' },
      setup_steps: [
        '1. Run: npx @jigyasudham/veto init  (auto-writes .github/copilot/mcp.json)',
        '2. Restart VS Code or your GitHub Copilot client',
        '3. Verify: call veto_status — should return { "status": "running" }',
      ],
      rate_limit_signals: ['rate limit', 'too many requests', '429', 'quota exceeded'],
      continue_command: 'veto_continue',
      notes: [
        'Copilot MCP requires VS Code Insiders and the pre-release version of GitHub Copilot Chat.',
      ],
    };
  }

  // ── JetBrains ───────────────────────────────────────────────────────────────
  if (platform === 'jetbrains') {
    return {
      platform,
      mcp_config: { mcpServers: { veto: mcpEntry }, config_path: 'Settings > Tools > MCP Servers' },
      setup_steps: [
        '1. Open JetBrains IDE Settings > Tools > MCP Servers',
        '2. Add a new server using stdio. Command: npx, Args: -y --package @jigyasudham/veto@latest veto-server',
        '3. Apply and restart the AI Assistant chat',
        '4. Verify: call veto_status — should return { "status": "running" }',
      ],
      rate_limit_signals: ['rate limit', 'too many requests', '429', 'quota exceeded'],
      continue_command: 'veto_continue',
      notes: [
        'JetBrains AI supports MCP as of 2025.2 EAP.',
      ],
    };
  }

  // ── Any other MCP app ───────────────────────────────────────────────────────
  if (platform === 'custom') {
    const client = clientSlug(appName) ?? 'my-app';
    return {
      platform,
      mcp_config: Object.fromEntries(snippets(client).map(s => [s.title, s.text])),
      setup_steps: [
        `1. Find where the app keeps its MCP servers, then run: npx @jigyasudham/veto@latest connect ${client} --config <that file>`,
        '   It keeps the other servers in the file, and veto doctor checks the app from then on.',
        '   Or paste the entry above whose shape matches the app\'s own docs.',
        '2. Fully restart the app',
        '3. Verify: call veto_status; `veto doctor` shows whether the app has actually started Veto',
      ],
      rate_limit_signals: ['rate limit', 'too many requests', '429', 'quota exceeded'],
      continue_command: 'veto_continue',
      notes: [
        'The app must be able to run MCP servers over stdio. Veto has no HTTP endpoint.',
        'VETO_CLIENT is the name the app\'s sessions are saved under.',
        'Transcript capture does not cover custom apps: it needs a reader for each app\'s chat format.',
      ],
    };
  }

// ── Claude / Gemini / Codex / Antigravity (existing platforms) ─────────────
  const configs: Record<Platform, { configPath: string; configKey: string; installCmd: string; notes: string[] }> = {
    claude: {
      configPath: '~/.claude.json (managed by `claude mcp add`; Claude Code does not read MCP servers from settings.json)',
      configKey:  'mcpServers',
      installCmd: 'claude mcp add veto -s user -- npx -y --package @jigyasudham/veto@latest veto-server',
      notes: [
        'Claude Code manages MCPs via `claude mcp add`, NOT via mcp_servers.json.',
        'The -s user flag is required — without it, the MCP is project-scoped and disappears in new windows.',
        'All veto_* tools appear natively in Claude Code once connected.',
        'Rate limits tracked per day — call veto_rate_status to check headroom.',
      ],
    },
    gemini: {
      configPath: '~/.gemini/settings.json',
      configKey:  'mcpServers',
      installCmd: 'npm install -g @google/gemini-cli',
      notes: [
        'Gemini CLI connects via stdio MCP — same server instance as Claude.',
        'Free tier: 1,500 requests/day (15 RPM) — Veto tracks this automatically.',
        'All veto_* tools work identically on Gemini as on Claude.',
      ],
    },
    antigravity: {
      configPath: '~/.gemini/config/mcp_config.json (managed by `agy mcp add`)',
      configKey:  'mcpServers',
      installCmd: 'agy mcp add veto -- npx -y --package @jigyasudham/veto@latest veto-server',
      notes: [
        'Antigravity reads its global MCP config from ~/.gemini/config/mcp_config.json.',
        'The older ~/.gemini/antigravity-cli/mcp_config.json is NOT read — a Veto entry there does nothing.',
        'Verify with `agy mcp list` (veto should show as enabled), then `veto doctor`.',
      ],
    },
    codex: {
      configPath: '~/.codex/config.toml (managed by `codex mcp add`)',
      configKey:  'mcp_servers.veto',
      installCmd: 'codex mcp add veto -- npx -y --package @jigyasudham/veto@latest veto-server',
      notes: [
        'Codex CLI stores MCP servers in config.toml under [mcp_servers.name], NOT in config.json.',
        'Use `codex mcp add veto -- npx -y --package @jigyasudham/veto@latest veto-server` to register.',
        'On Windows, replace `npx` with `npx.cmd` — the Rust binary cannot resolve bare npx.',
        'Verify registration with `codex mcp list` — veto should appear as enabled.',
        'ChatGPT web app does NOT support MCP — Codex CLI is the only OpenAI option.',
      ],
    },
    cline: {
      configPath: '~/.cline/data/settings/cline_mcp_settings.json',
      configKey:  'mcpServers',
      installCmd: 'npx @jigyasudham/veto@latest init',
      notes: [
        'The Cline CLI, VS Code extension and JetBrains plugin share this one file, so a single entry covers all three.',
        'On Windows use npx.cmd as the command. `veto init` writes the right one for your system.',
        '`cline mcp add` replaces an existing veto entry, dropping its timeout and autoApprove; `veto init` keeps them.',
        'All 93 tool schemas take about 20K tokens of context. To advertise 9 instead, add "env": { "VETO_COMPACT": "1" } to the entry.',
      ],
    },
    xevyocode: {
      configPath: '~/.config/xevyocode/xevyocode.json',
      configKey:  'mcp.servers',
      installCmd: 'pip install xevyocode',
      notes: [
        'xevyocode is a fork of OpenCode 2 and keeps servers under mcp.servers, with the command as one list.',
        'It introduces itself as "opencode"; VETO_CLIENT in the entry is how Veto knows it is xevyocode.',
        '`xevyocode mcp add` replaces an existing veto entry, dropping its timeout; `veto init` keeps it.',
        'Tools appear to the model as veto_veto_status and so on: xevyocode puts the server name first.',
        'All 93 tool schemas take about 20K tokens of context. To advertise 9 instead, add "VETO_COMPACT": "1" to the entry\'s environment.',
      ],
    },
  };

  const cfg = configs[platform as Platform] ?? configs['claude'];

  const claudeSteps = [
    `1. Run: claude mcp add veto -s user -- npx -y --package @jigyasudham/veto@latest veto-server`,
    `   The -s user flag makes Veto available in ALL Claude Code windows and projects.`,
    `2. Fully restart Claude Code (quit and reopen — not just reload window)`,
    `3. Verify: call veto_status — should return { "status": "running" }`,
    `   Tip: run this once and it persists globally. No need to re-run per project.`,
  ];

  const antigravitySteps = [
    `1. Run: agy mcp add veto -- npx -y --package @jigyasudham/veto@latest veto-server`,
    `   On Windows use npx.cmd. Or run: npx @jigyasudham/veto@latest init  (does this for you)`,
    `2. Verify registration: agy mcp list  (veto should show as enabled)`,
    `3. Fully restart Antigravity`,
    `4. Verify: call veto_status; \`veto doctor\` shows whether Antigravity has actually started Veto`,
  ];

  const clineSteps = [
    `1. Open Cline at least once, then run: npx @jigyasudham/veto@latest init`,
    `   It adds Veto to ~/.cline/data/settings/cline_mcp_settings.json and keeps your other servers.`,
    `   By hand: in Cline, MCP Servers > Configure > Configure MCP Servers, and add the entry above.`,
    `2. Fully restart Cline (in VS Code, run "Developer: Reload Window")`,
    `3. Verify: call veto_status; \`veto doctor\` shows whether Cline has actually started Veto`,
  ];

  const xevyocodeSteps = [
    `1. Run: npx @jigyasudham/veto@latest init`,
    `   It adds Veto to ~/.config/xevyocode/xevyocode.json (or .jsonc) and keeps your other settings.`,
    `2. Quit xevyocode, then run: xevyocode service restart`,
    `   Its background server keeps the old settings until it restarts.`,
    `3. Verify: xevyocode mcp list shows veto as connected; then call veto_status`,
  ];

  const codexSteps = [
    `1. Run: codex mcp add veto -- npx -y --package @jigyasudham/veto@latest veto-server`,
    `   On Windows, use npx.cmd instead of npx (Codex Rust binary requires the .cmd extension).`,
    `   Windows: codex mcp add veto -- npx.cmd -y --package @jigyasudham/veto@latest veto-server`,
    `2. Verify registration: codex mcp list  (veto should appear as enabled)`,
    `3. Fully restart Codex CLI`,
    `4. Verify: call veto_status — should return { "status": "running" }`,
    `   NOTE: Do NOT edit ~/.codex/config.json — Codex ignores mcpServers in that file.`,
  ];

  const genericSteps = [
    `1. Install: ${cfg.installCmd}`,
    `2. Run: npx @jigyasudham/veto init  (writes MCP config to ${cfg.configPath})`,
    `3. Fully restart ${platform} CLI (config is global — applies to all projects)`,
    `4. Verify: call veto_status — should return { "status": "running" }`,
  ];

  const codexMcpConfig = {
    toml_path: '~/.codex/config.toml',
    toml_entry: '[mcp_servers.veto]\ncommand = \'npx.cmd\'  # Windows; use \'npx\' on Linux/Mac\nargs = [\'-y\', \'--package\', \'@jigyasudham/veto@latest\', \'veto-server\']',
    preferred_method: 'codex mcp add veto -- npx.cmd -y --package @jigyasudham/veto@latest veto-server',
    warning: 'config.json mcpServers key is ignored by Codex CLI — use config.toml only',
  };

  return {
    platform,
    mcp_config: platform === 'codex' ? codexMcpConfig : platform === 'xevyocode' ? {
      mcp: { servers: { veto: serverEntry({ key: 'mcp.servers', style: 'opencode', client: 'xevyocode' }) } },
    } : { [cfg.configKey]: { veto: platform === 'cline' ? { ...mcpEntry, timeout: 60 } : mcpEntry } },
    setup_steps: platform === 'claude' ? claudeSteps : platform === 'antigravity' ? antigravitySteps : platform === 'codex' ? codexSteps : platform === 'cline' ? clineSteps : platform === 'xevyocode' ? xevyocodeSteps : genericSteps,
    rate_limit_signals: ['rate limit', 'too many requests', '429', 'quota exceeded', 'resource exhausted'],
    continue_command: 'veto_continue',
    notes: cfg.notes,
  };
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function selectTarget(from: Platform, rateStatus: ReturnType<typeof getRateStatus>): Platform {
  const order: Platform[] = from === 'claude'
    ? ['gemini', 'antigravity', 'codex']
    : from === 'gemini'
    ? ['antigravity', 'codex', 'claude']
    : from === 'antigravity'
    ? ['codex', 'claude', 'gemini']
    : ['claude', 'gemini', 'antigravity'];

  for (const p of order) {
    if (rateStatus[p].status !== 'critical') return p;
  }
  // All critical — pick the one with most headroom remaining
  return order.reduce((best, p) =>
    rateStatus[p].used_percent < rateStatus[best].used_percent ? p : best
  , order[0]);
}

function buildInstructions(
  sessionId: string,
  from: Platform,
  to: Platform,
): string {
  const fromStatus = buildEntry(from);
  const toStatus = buildEntry(to);
  const lines: string[] = [
    `── Veto Handoff ──────────────────────────────────────────`,
    `From:     ${from.padEnd(8)} (${fromStatus.used_percent}% used)`,
    `To:       ${to.padEnd(8)} (${toStatus.used_percent}% used)`,
    `Session:  ${sessionId}`,
    ``,
    `On ${to}:`,
    `  1. Open a new terminal with ${to} CLI`,
    `  2. Veto there reads the same local database — every saved session is available`,
    `  3. Call:  veto_continue`,
    `     Veto restores full context automatically.`,
    `     Nothing needs to be re-explained.`,
    ``,
    `Or if you have the session ID:`,
    `  veto_continue { "session_id": "${sessionId}" }`,
    `If ${to} has no veto_* tools (Veto did not load there), the CLI does the same restore:`,
    `  veto continue ${sessionId.slice(0, 8)} --as ${to}`,
    ``,
    `Rate resets at: ${fromStatus.resets_at.slice(0, 16)} UTC`,
    `─────────────────────────────────────────────────────────`,
  ];

  return lines.join('\n');
}
