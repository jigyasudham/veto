// Which AI CLI is actually hosting this Veto server?
//
// Until now Veto only knew this if the model told it, via the `platform` arg on
// veto_session_save. That is a self-report: it defaults to "claude" when
// omitted, and nothing stops a model in Codex from leaving it at the default.
// For most uses that is a cosmetic error, but transcript capture picks WHICH
// HOST'S TRANSCRIPT FILE to archive from it, so a wrong platform silently
// captures nothing (or, worse, the wrong CLI's session).
//
// MCP already carries the answer. Every client sends `clientInfo` in the
// `initialize` handshake, and the SDK exposes it as `server.getClientVersion()`.
// That is ground truth about the process Veto is running inside, so it does not
// depend on the model reporting anything.
//
// MATCHING IS DELIBERATELY LOOSE. These strings belong to other projects and can
// change without notice — the same "version lottery" that produced the fts5,
// SQLITE_RANGE and SDK-minor bugs. So this matches a marker substring rather
// than an exact table, an unrecognized host resolves to null (callers fall back
// to the declared platform) instead of being forced into a guess, and the raw
// string is always kept so an unknown host is diagnosable rather than invisible.

export type HostPlatform = 'claude' | 'codex' | 'gemini';

export type HostClient = { name: string; version?: string; title?: string };

/**
 * Marker → platform. Substrings, matched case-insensitively against the client's
 * reported name (then title). Observed forms include "claude-code", "claude-ai",
 * "codex", "codex-cli", "gemini-cli"; the marker form covers variants of each
 * without pinning an exact string that upstream may rename.
 */
const MARKERS: Array<[string, HostPlatform]> = [
  ['claude', 'claude'],
  ['codex', 'codex'],
  ['gemini', 'gemini'],
];

/**
 * Which app is hosting Veto: who saved, who resumed, and whose chat capture
 * archives. Wider than HostPlatform, the CLIs matched by marker alone.
 *
 * Antigravity reports itself as "antigravity-client" (seen 2026-09-26 in
 * ~/.veto/host-starts.json). It matched none of the markers above, so its
 * saves were labelled "claude" by default, its resumes went unrecorded, and a
 * model inside it that declared "gemini" pointed transcript capture at Gemini
 * CLI's files — another app's chat. Capture now reads Antigravity's own.
 */
export type HostApp = HostPlatform | 'antigravity' | 'cline' | 'xevyocode';

/**
 * Cline calls itself "Cline" from the VS Code extension and "@cline/core" from
 * its CLI. Roo Code began as "Roo-Cline", so a name with "roo" is not Cline.
 */
export const CLINE_CLIENT = /^(?!.*roo).*\bcline\b/i;

const APP_MARKERS: Array<[string, HostApp]> = [
  ['antigravity', 'antigravity'],
  ['jetski', 'antigravity'],
  ['xevyo', 'xevyocode'],
];

/** The app, by name. Antigravity markers are checked first: it is Gemini-powered but is not Gemini CLI. */
export function classifyHostApp(name: string | null | undefined): HostApp | null {
  if (!name) return null;
  if (CLINE_CLIENT.test(name)) return 'cline';
  const n = name.toLowerCase();
  for (const [marker, app] of APP_MARKERS) if (n.includes(marker)) return app;
  return classifyHost(name);
}

/** The hosting app, or null when it cannot be told. */
export function detectHostApp(server?: { getClientVersion?: () => unknown }): HostApp | null {
  detectHostPlatform(server); // populates the cached identity
  const named = classifyHostApp(observed?.name) ?? classifyHostApp(observed?.title);
  if (named) return named;
  const declared = configuredClient();
  return declared && (HOST_APPS as readonly string[]).includes(declared) ? declared as HostApp : null;
}

const HOST_APPS = ['claude', 'codex', 'gemini', 'antigravity', 'cline', 'xevyocode'] as const satisfies readonly HostApp[];

/** An app's name as a label: lower case, no spaces, short. Null when nothing usable is left. */
export function clientSlug(name: string | null | undefined): string | null {
  return (name ?? '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').slice(0, 40).replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '') || null;
}

/**
 * The name Veto's own entry in an app's config carries, as VETO_CLIENT.
 *
 * `veto init` and `veto connect` write it for apps whose handshake does not say
 * who they are: xevyocode, a fork, still introduces itself as "opencode", and
 * Veto has no marker for an app it has never heard of. A name the handshake does
 * settle wins, so an entry copied from one app's config into Claude Code's
 * cannot mislabel Claude.
 */
export function configuredClient(env: NodeJS.ProcessEnv = process.env): string | null {
  return clientSlug(env.VETO_CLIENT);
}

/**
 * What to call the app hosting Veto, including apps Veto has no special support
 * for. Null when neither the handshake nor the config names one Veto can rely on.
 */
export function hostLabel(server?: { getClientVersion?: () => unknown }): string | null {
  const app = detectHostApp(server);
  if (app) return app;
  return configuredClient() ?? (/^opencode\b/i.test(observed?.name ?? '') ? 'opencode' : null);
}

let observed: HostClient | null = null;

/** Record the client identity from the MCP initialize handshake. Never throws. */
export function recordHostClient(impl: unknown): void {
  try {
    if (!impl || typeof impl !== 'object') return;
    const i = impl as Record<string, unknown>;
    if (typeof i.name !== 'string' || !i.name.trim()) return;
    observed = {
      name: i.name,
      version: typeof i.version === 'string' ? i.version : undefined,
      title: typeof i.title === 'string' ? i.title : undefined,
    };
  } catch { /* identity is best-effort; never break a connection over it */ }
}

/** The raw reported client identity, for diagnostics. Null before initialize. */
export function hostClient(): HostClient | null {
  return observed;
}

/** Classify a client name. Exported for testing and for `veto doctor`-style output. */
export function classifyHost(name: string | null | undefined): HostPlatform | null {
  if (!name) return null;
  const n = name.toLowerCase();
  for (const [marker, platform] of MARKERS) if (n.includes(marker)) return platform;
  return null;
}

/**
 * The host CLI, or null when it cannot be determined (no handshake yet, or a
 * client Veto does not recognize). Pass the MCP server to read the handshake
 * lazily — the value is cached, since it cannot change within a connection.
 */
export function detectHostPlatform(server?: { getClientVersion?: () => unknown }): HostPlatform | null {
  if (!observed && server && typeof server.getClientVersion === 'function') {
    try { recordHostClient(server.getClientVersion()); } catch { /* ignore */ }
  }
  return classifyHost(observed?.name) ?? classifyHost(observed?.title);
}

/** Test seam — resets the cached identity. */
export function resetHostClient(): void {
  observed = null;
}
