# OpenRouter Usage

[OpenRouter](https://openrouter.ai) credits, key limits, and spend in [Paseo](https://paseo.sh). Uses your existing OpenCode sign-in when available, so there is no second key to configure.

![Illustration of OpenRouter credits and a monthly key limit in Paseo](assets/hero.png)

## Install

Requires Paseo 0.22.1 or later with plugins enabled.

```bash
paseo plugin install git:mark-omarov/paseo-openrouter-usage
```

Open **Settings → Plugins → OpenRouter Usage** to choose what appears on the card and where credentials come from.

![OpenRouter Usage settings](assets/settings.png)

## What you get

- Account credits purchased, used, and remaining.
- API key spending limits, including reset periods when OpenRouter reports them.
- Optional daily, weekly, monthly, and total key spend.
- Optional free-model daily request quota.
- A credits meter in the sidebar summary. Other balances can be pinned from Usage.

For OpenCode, an agent's usage popover reads the session's own credential store. That store login takes precedence over a conflicting session environment key. Without a store login, an explicit session key must match a configured source. A different session store is reported as its own account. For other providers, the popover appears only when the session routes to OpenRouter with the active API key. Management-only credentials are never matched to an agent.

## Credentials

Automatic mode checks these sources in order:

1. Keys saved in the plugin settings.
2. OpenCode's credential store, including `auth.json` for older OpenCode versions.
3. `OPENROUTER_API_KEY` and `OPENROUTER_MANAGEMENT_KEY` in the daemon environment.

You can restrict the source to OpenCode or saved keys. Saved keys are verified with OpenRouter before they are written to `~/.config/paseo-openrouter-usage/keys.json` with owner-only file permissions where supported. `XDG_CONFIG_HOME` changes that location. On Windows, the default is `%APPDATA%\paseo-openrouter-usage\keys.json`.

A management key is optional. Add one only if your organization does not allow the active API key to read account credits. OpenCode session reports do not borrow a saved or environment management key; they use the session's own API key for both usage requests.

## Privacy

Usage requests read only the selected credential source and send that key to `https://openrouter.ai` for `GET /api/v1/key` and `GET /api/v1/credits`. The settings status separately checks which supported sources are present, returning only source names and booleans, never key values. Keys never appear in reports or logs. The plugin does not read conversations or workspace files, and does not use credentials for other services.

## Development

Requires Node.js 24 or later.

```bash
npm ci
npm run typecheck
npm test
paseo plugin install "$PWD"
paseo plugin reload paseo-openrouter-usage
```

The hero illustration uses sample data. `assets/settings.png` is a dark-mode capture of the real settings screen, cropped to exclude host details. Editable SVG sources for the icon and hero are in `assets/src/`.

[Listing overview](OVERVIEW.md) · [License](LICENSE)
