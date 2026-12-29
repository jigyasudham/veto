# Veto 3.13.2 — release candidate

Simpler 3.13.0 notes in the documentation. Nothing Veto does has changed.

---

# Veto 3.13.1

Clearer xevyocode wording in the documentation and the setup steps. Nothing Veto
does has changed.

---

# Veto 3.13.0

xevyocode support, and `veto connect` for any other app that runs MCP servers.

- `veto init` registers Veto in xevyocode's config and writes the fallback skill;
  `veto doctor` checks it. Saves, resumes and handoffs are recorded as
  `xevyocode`. With transcript capture on, its chats are archived and searchable.
- `veto connect` shows the entry to paste into any MCP app, or writes it into the
  config file you name. `veto init` and `veto doctor` then cover that app.
- Apps Veto does not know are labelled with their own name instead of `claude`.
- `veto init` recognises a correct entry in a config file that has comments.
- `veto api` contract v1: `xevyocode` joins `additional_transcript_sources`.

What was checked, on Windows: the real xevyocode 1.0.3 (registration, the npx
entry, tool calls, save, archive and search from a second chat) with a scripted
stand-in for the model, and `veto connect` with a separate MCP app
(connects). Not checked: a chat with Xevyo's hosted models, and xevyocode on
macOS or Linux.

Trial 3 is unaffected: no lessons code or selector changed.

---

# Veto 3.12.0

Cline support, for its CLI, VS Code extension and JetBrains plugin.

- `veto init` registers Veto in `~/.cline/data/settings/cline_mcp_settings.json`,
  the file all three share, and writes a short rule and the fallback skill to
  Cline's folders. `veto doctor` checks the registration.
- Saves, resumes and handoffs made in Cline are recorded as `cline`; they were
  recorded as `claude`.
- With transcript capture on, Cline chats are archived and searchable.
- `veto init` no longer discards your own settings (`env`, `timeout`,
  `autoApprove` …) on an existing entry in any app it sets up through a JSON file.
- `veto_memory_search` finds notes stored before Veto knew the project; they
  disappeared from search once a session was saved or restored.
- `veto api` contract v1 gains `additional_transcript_sources`; nothing is
  removed or renamed.

What was checked: Cline's published chat format and its source at 9989d14
(2026-12-16); registration with the real Cline CLI 3.0.77 on Windows; and live
chats in the VS Code extension 4.1.30 on Windows: status, save, archive, search
and restoring the session in a new chat. Not checked: a live chat in the CLI or
the JetBrains plugin, and any Cline version that keeps its MCP settings inside
VS Code's own storage, which Veto does not detect.

Trial 3 is unaffected: no lessons code or selector changed.

---

# Veto 3.11.0

Trial 3 connects lexical-alias-v1 to prospective shadow collection. Veto
3.10.0 only provided a preview; it could not start Trial 3.

Run `veto lessons trial prepare` after Trial 2 closes or finishes. This retains
Trial 2's evidence and consent receipt, copies the project lists, and prepares
fresh Trial 3 settings without starting collection. Review the
[protocol](TRIAL-3.md) and lists, then run `veto lessons trial` in your own
terminal and type `yes` to start.

Trial 3 remains local and deterministic, stops at 12 chosen note occurrences
or 70 days, and delivers no notes to any AI. It keeps the first-request trigger
and shared save-time budget. Its counters are separate from earlier trials.
`veto lessons trial previous` displays Trial 2; `trial close` preserves evidence
on withdrawal. Preparation cannot reset a started Trial 3.

Upgrade and reconnect every client before activation. Old binaries cannot
collect Trial 3, and their config writes can drop its settings, stopping
collection. Existing Trial 3 rows prevent preparation from silently restarting
it after such loss. No database migration or historical re-scoring occurs.

Preview stays unavailable while a trial runs. Trial 2 keeps its original
selector. Development alias tests do not establish real-world usefulness;
assessment is a separate owner-authorized step after collection ends.

Design council b571b50b-8131-4446-90f9-a0fc28288165: YELLOW, with conditions for
fresh consent, isolation, frozen rules and restart prevention. This was
host-reasoned review, not independent evidence of effectiveness.

Before release: pass the Linux/Windows Node matrix and package checks, run the
release workflow in dry-run mode, and freeze the reviewed protocol/source
hashes before activation. Publication and activation are separate steps.
