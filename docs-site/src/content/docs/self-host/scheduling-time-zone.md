---
title: "Scheduling time zone"
description: "Set the civil time zone for GoodBrief schedules, the reader and Cloud Scheduler."
answer: "GoodBrief uses Europe/Zurich when the scheduling time zone is unset or empty. To use another zone, configure the API, recap job, reader build and Cloud Scheduler jobs with the same IANA time zone."
---

| Where | Setting | Default in GoodBrief |
| --- | --- | --- |
| Cloud Run API service and recap job | `SCHEDULE_TIME_ZONE` | `Europe/Zurich` |
| Static reader build | `VITE_SCHEDULE_TIME_ZONE` | `Europe/Zurich` |

Use a named IANA zone such as `America/New_York`. An invalid name or a numeric UTC offset stops API startup or the reader build with an error naming the setting. Supply the reader value when building the Firebase Hosting assets.

Set the **time zone on each Cloud Scheduler job definition** to the same zone. The cron expression then uses the same local hours and weekdays as the application. For example, a daily 07:00 recap in New York is due at 12:00 UTC in winter and 11:00 UTC in summer.

By default, feed checks, recap windows and their schedule labels use the install zone. It also supplies the default for story and metric schedules. A story with an explicitly saved time zone continues to use that zone.

See the [Google Cloud architecture](/self-host/architecture/) for the scheduled request flow and the [self-hosting tracker](https://github.com/goodbrief/goodbrief/issues/39) for the install plan.

## Per-user time zone

A new account inherits the installation schedule zone, which defaults to `Europe/Zurich`. In **Settings → Account & security → Profile → Time zone**, choose a named IANA zone and save it. Choose **Installation default** to clear the preference. The personal zone sets the local hour and date for recurring recaps, their article windows and delivery, and the default for story and metric schedules. A saved story zone takes precedence. The next scheduler tick processes a due slot. Feed polling and Cloud Scheduler continue to use the installation zone.

The reader uses the selected zone for timestamps. Without a preference, schedule labels use the installation zone and previously browser-local timestamps use the browser zone. MCP clients can set `settings.time_zone` with `update_user_settings`. Send `null` or an empty string to clear it. `get_user_settings` returns the stored value in `settings.time_zone` and the effective zone in `schedule_timezone`.
