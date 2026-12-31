# Paseo Realtime Voice (`paseo-realtime-voice`)

Desktop & Web Paseo plugin that integrates OpenAI's **Realtime GA API (`gpt-realtime`)** for full-duplex voice orchestration and streaming dictation inside Paseo.

## Features

- **Focused Agent + Global Orchestration**: Starts with the active agent's context and exposes 8 Paseo tools (`get_focused_agent_context`, `list_workspaces`, `list_agents`, `inspect_agent`, `send_agent_prompt`, `create_agent`, `set_focus_agent`, `list_pending_permissions`).
- **Proactive Announcements**: Optionally announces aloud when tracked/focused agents finish, error, or await permission approval (queued so it never cuts off active speech).
- **Dual Transport**:
  - **WebRTC Direct (default)**: Server-side SDP exchange via `POST <baseUrl>/realtime/calls`; API key stays on the daemon while audio streams directly with native Opus & echo cancellation.
  - **WebSocket Relay**: 24 kHz PCM16 streamed through the Paseo daemon (`wss://<baseUrl>/realtime`), supporting daemon `HTTPS_PROXY` / `HTTP_PROXY`, loopback WebRTC AEC for MacBook speakers, and an optional half-duplex speaker guard.
- **Toggleable Native Composer Button Takeover (Desktop / Web)**:
  - Two independent switches in Settings & the Composer Pill Popover control whether Paseo's bottom-right **Voice Mode** and **Dictation (Mic)** buttons trigger this plugin or Paseo's built-in voice features.
  - Strict locale whitelist across all 9 Paseo languages guarantees **Stop Agent** and **Send Message** buttons are never intercepted.
- **Multi-Host Ready**: Safe to install simultaneously on both local `MacBook Pro` and remote `US VPS Claude` daemons with renderer-global single-mic auto-handoff.

## Install on Local MacBook Pro Daemon

```bash
cd /Users/normanzuo/PersonalRepos/paseo-realtime-voice
npm install
npm run typecheck
npm test
paseo plugin install /Users/normanzuo/PersonalRepos/paseo-realtime-voice
paseo plugin ls
```

Reload after local edits:

```bash
paseo plugin reload paseo-realtime-voice
paseo plugin logs paseo-realtime-voice
```

## Install on Remote `US VPS Claude` Daemon

Make sure `pluginsEnabled: true` is set on the VPS daemon (**Settings → US VPS Claude → Plugins → Enable plugins**), then either:

1. **Via Git repo**: push this folder to a Git repository and run on the VPS:
   ```bash
   paseo plugin install github:<your-user>/paseo-realtime-voice
   ```
2. **Via `rsync` / `scp`**: copy this directory to the VPS (excluding `node_modules`), run `npm install`, then:
   ```bash
   paseo plugin install /path/to/paseo-realtime-voice
   ```

Then open **Settings → US VPS Claude → Plugins → Realtime Voice** to save your OpenAI API key and pick `WebRTC` (if your Mac has TUN/VPN) or `WebSocket Relay` (if you want OpenAI traffic routed through the US VPS).
