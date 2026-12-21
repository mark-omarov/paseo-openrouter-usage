OpenRouter Usage adds your OpenRouter account credits, API key spending limit, and optional spend breakdowns to Paseo's Usage view. It also adds a settings screen for choosing the visible metrics and credential source.

## Setup

Requires Paseo 0.22.1 or later. Open **Settings → Plugins → OpenRouter Usage**, or run **OpenRouter Usage settings** from the Command Center.

Automatic credential discovery checks, in order:

1. Keys saved in the plugin settings.
2. OpenCode's credential store, including `auth.json` for older OpenCode versions.
3. `OPENROUTER_API_KEY` and `OPENROUTER_MANAGEMENT_KEY` in the daemon environment.

You can restrict discovery to OpenCode or saved keys. Keys saved in settings are verified with OpenRouter before they are stored in `~/.config/paseo-openrouter-usage/keys.json` with owner-only file permissions where supported. `XDG_CONFIG_HOME` changes that location. Environment variables must be set where the daemon starts.

A management key is optional. It is useful for organization accounts where an ordinary member key can read its own usage but cannot read account-wide credits.

## What it shows

- Account credits purchased, used, and remaining in USD.
- The API key's spending limit, with a daily, weekly, or monthly label and reset time when OpenRouter reports one.
- Optional spend today, this week, this month, and in total. Periods are UTC.
- Optional daily free-model request usage and tier limit.

The credits percentage meter is selected for the sidebar summary by default. You can turn it off and pin other balances from Paseo's Usage controls.

An agent's usage popover shows the account when the session uses the configured key. This covers OpenCode sessions using an `openrouter/` model and other providers whose OpenAI-compatible or Anthropic-compatible base URL points to OpenRouter with the same key. Sessions using another key or provider are not matched.

## Data access and limits

The plugin reads the selected credential on the daemon host and sends it only to `https://openrouter.ai` for `GET /api/v1/key` and `GET /api/v1/credits`. Keys are not included in usage reports, status responses, or logs. The plugin does not read conversations, workspace files, or credentials for other services.

Only one configured credential source is shown. Spend rows describe the active API key, not every key on the account. Credits describe the whole account. OpenRouter's API availability and response format determine what can be displayed. Keys without a spending limit or free-model quota omit those rows.
