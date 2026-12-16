---
title: "MCP tools in the Settings workspace"
description: "Map existing Settings tools to their proposed group names and understand the legacy settings projection."
---

## IA mapping

The panel IDs below identify Settings destinations. The proposed names provide a compatibility plan for a later change to existing tools. Existing clients can continue using the current names. For a one-release transition, both names should call the same handler with the same grants, projections and audit behavior. Use `tools/list` to discover which names your installation provides.

| Current tool | Settings group (panel ID) | Proposed name or alias |
| --- | --- | --- |
| `list_audio_voices`, `generate_recap_audio` | Recaps · `recaps` / editions | `recap_list_audio_voices`, `recap_generate_audio` |
| `generate_recap`, `generate_episode_recap` | Recaps · `recaps` / editions | `recap_generate`, `recap_generate_episode` |
| `get_recap_status` | Recaps · `recaps` / editions | `recap_get_status` |
| Edition, module and revision tools | Recaps · `recaps` / editions and sections | Both verb-first and `recap_` names are available. [Per-tool mapping](/mcp/recap-tools/) |
| `list_feeds`, `add_feed`, `update_feed` | Sources & feeds · `sources` | `source_list`, `source_add`, `source_update` |
| `get_source_health`, `update_source_health_settings`, `apply_source_health_decisions` | Sources & feeds · `sources` | `source_get_health`, `source_update_health`, `source_apply_health_decisions` |
| `list_user_notifications` | Notifications & delivery · `delivery` | `delivery_list_notifications` |
| `update_user_settings` (episode email), `update_source_health_settings` (review cadence) | Notifications & delivery · `delivery` | Use `delivery_update_recap_email` for episode briefs, `update_recap_edition` for edition email and `delivery_update_review_cadence` for reviews |
| `update_appearance` | Reading · `reading` | `reading_update_appearance` |
| `update_display_name` | Account & security · `account` | `account_update_display_name` |
| `get_user_settings`, `update_user_settings` | Models & advanced · `models` and cross-group compatibility | Keep aggregate names. Group-specific reads and writes can use `model_get_settings`, `model_update_preferences`, `model_update_prompts`, `model_update_caps` and `model_update_fallbacks`. |
| Session-only assistant grants and provider credentials | Connections · `connections` | No existing MCP editor to alias. A future capability read would need separate consent. |
| Session-only administrative operations | Administration · `admin` | No personal MCP equivalent. |

Per-edition weather locations and market tickers use a weather or markets module's `widget_config`. The proposed shared-preference names are `recap_get_weather`, `recap_update_weather`, `recap_get_watchlist` and `recap_update_watchlist`. These address the shared settings, while a module update addresses one edition.

## What get_user_settings shows

Call `get_user_settings` with `{}` and `settings:read` to read the allowlisted legacy profile projection, feature defaults and effective `schedule_timezone`. Its `settings` object includes the following recap-related keys when present.

| Key | Projection |
| --- | --- |
| `recap_output_language`, `recap_source_filters` | Output language, source-type inclusion switches and configured X feed selection |
| `youtube_episode_recap`, `podcast_episode_recap` | Episode enabled state, email and custom prompt |
| `weather`, `market_tickers` | Projected weather locations and the legacy ticker symbol/label array. The per-edition widget config and the canonical shared `market_watchlist` object have separate shapes. |
| `time_zone`, `tts`, `podcast_stt` | Stored schedule zone and permitted speech/transcription preferences |

For native Gemini speech, set `settings.tts.provider` to `gemini` in `settings_update`. The supported models are `gemini-3.8-flash-tts` (default) and `gemini-3.8-flash-lite-tts`. Omitting `model` preserves a saved choice. Set `voice` and `style` in the same object. The [podcast guide](/delivery/podcast-feed/) explains speech request limits.

Other projected keys are `theme`, `colorMode`, `model_preferences`, `custom_prompts`, `ai_fallback`, `llm_caps` and `top_stories_enabled`. Defaults are returned in `defaults.models`, `defaults.prompts` and `defaults.recap_prompts`. Credentials, grants and administrative fields are excluded. Use the edition and module tools for versioned configuration and history. The legacy aggregate write retains its existing `settings` **and** `ai_actions` requirements.

Use `list_recap_editions` and `list_recap_modules` for recurring recap settings. The aggregate names `settings_update` and `update_user_settings` reject `recaps` and `recap_extras`. Save the edition’s audio, schedule, model and delivery with `update_recap_edition`. Use `set_recap_module_prompt` and `update_recap_module` for its sections.
