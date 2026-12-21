# OpenRouter Usage

OpenRouter credits, key limits, and spend in [Paseo](https://paseo.sh). Uses your existing OpenCode sign-in when available, so there is no second key to configure.

![OpenRouter credits and monthly key limit in Paseo](assets/hero.png)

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

An agent's usage popover shows the same account when that session uses the configured OpenRouter key. This includes OpenCode sessions using an `openrouter/` model and other providers routing to OpenRouter with a matching key.

## Credentials

Automatic mode checks these sources in order:

1. Keys saved in the plugin settings.
2. OpenCode's credential store, including `auth.json` for older OpenCode versions.
3. `OPENROUTER_API_KEY` and `OPENROUTER_MANAGEMENT_KEY` in the daemon environment.

You can restrict the source to OpenCode or saved keys. Saved keys are verified with OpenRouter before they are written to `~/.config/paseo-openrouter-usage/keys.json` with owner-only file permissions where supported. `XDG_CONFIG_HOME` changes that location.

A management key is optional. Add one only if your organization does not allow the active API key to read account credits.

## Privacy

The plugin reads only the selected OpenRouter credential and sends it to `https://openrouter.ai` for `GET /api/v1/key` and `GET /api/v1/credits`. Keys never appear in reports, settings status, or logs. It does not read conversations or workspace files, and does not use credentials for other services.

## Development

Requires Node.js 24 or later.

```bash
npm ci
npm run typecheck
npm test
paseo plugin install "$PWD"
paseo plugin reload paseo-openrouter-usage
```

The images in `assets/` use sample data. Their editable SVG sources are in `assets/src/`.

[Listing overview](OVERVIEW.md) · [License](LICENSE)
