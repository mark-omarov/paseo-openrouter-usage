OpenRouter Usage adds your OpenRouter account credits, API key spending limit, and optional spend breakdowns to Paseo's Usage view. It also adds a settings screen for choosing the visible metrics and credential source.

## Setup

Requires Paseo 0.22.1 or later. Open **Settings → Plugins → OpenRouter Usage**, or run **OpenRouter Usage settings** from the Command Center.

Automatic credential discovery checks, in order:

1. Keys saved in the plugin settings.
2. OpenCode's credential store, including `auth.json` for older OpenCode versions.
3. `OPENROUTER_API_KEY` and `OPENROUTER_MANAGEMENT_KEY` in the daemon environment.

You can restrict discovery to OpenCode or saved keys. Keys saved in settings are verified with OpenRouter before they are stored in `~/.config/paseo-openrouter-usage/keys.json` with owner-only file permissions where supported. `XDG_CONFIG_HOME` changes that location. On Windows, the default is `%APPDATA%\paseo-openrouter-usage\keys.json`. Environment variables must be set where the daemon starts.

A management key is optional. It is useful for organization accounts where an ordinary member key can read its own usage but cannot read account-wide credits.

## What it shows

- Account credits purchased, used, and remaining in USD.
- The API key's spending limit, with a daily, weekly, or monthly label and reset time when OpenRouter reports one.
- Optional spend today, this week, this month, and in total. Periods are UTC.
- Optional daily free-model request usage and tier limit.

The credits percentage meter is selected for the sidebar summary by default. You can turn it off and pin other balances from Paseo's Usage controls.

For OpenCode, an agent's usage popover reads the session's own credential store. That store login takes precedence over a conflicting session environment key. Without a store login, an explicit session key must match a configured source. A different session store is reported as its own account. For other providers, the session must route to OpenRouter with the active API key. Management-only credentials are never matched to an agent. OpenCode session reports do not borrow a saved or environment management key; they use the session's own API key for both usage requests.

## Data access and limits

Usage requests read only the selected credential source on the daemon host and send that key only to `https://openrouter.ai` for `GET /api/v1/key` and `GET /api/v1/credits`. The settings status separately checks which supported sources are present and returns only source names and booleans, never key values. Keys are not included in usage reports or logs. The plugin does not read conversations or workspace files, and does not use credentials for other services.

Only one configured credential source is shown. Spend rows describe the active API key, not every key on the account. Credits describe the whole account. OpenRouter's API availability and response format determine what can be displayed. Keys without a spending limit or free-model quota omit those rows.
