# Privacy and diagnostics

T3 Fork does not collect or send product analytics. Relay connection tracing is also
disabled in the server, desktop app, web app, and mobile app. Environment variables,
managed policy, and configured ingest credentials cannot enable this reporting.

This applies to fork builds. Official upstream apps and app.t3.codes retain their
own reporting behavior.

Mobile crash reports and startup timing reports are disabled, including on installs
that previously enabled them. You can still inspect local startup crash logs under
**Settings > About T3 Code > Diagnostics** and copy details for a bug report.

Local logs, resource monitoring, and diagnostic exports to your own receiver remain
available.

## Agent activity for mobile notifications

When **Publish agent activity** is enabled on a host, it sends project and thread titles, model
names, activity status, and environment and thread identifiers to the T3 Connect relay for
[mobile notifications and live activities](./mobile-notifications.md). This feature is independent
of analytics and diagnostic reporting.

## Export diagnostics to your own OpenTelemetry receiver

Open **Settings → Maintenance → Diagnostics** (per environment) and enter OTLP HTTP endpoints (e.g. `http://localhost:4318/v1/traces`), save, and restart the server. Use **Test** to verify connectivity.

`T3FORK_OTLP_*_URL` and standard `OTEL_EXPORTER_OTLP_*` env vars override saved settings (use `T3FORK_OTLP_HEADERS` / `T3FORK_OTLP_PROTOCOL=http/protobuf` or the standard `OTEL_EXPORTER_OTLP_*` equivalents for auth and protobuf). Saved endpoints are sent without headers (neither `T3FORK_OTLP_HEADERS` nor `OTEL_EXPORTER_OTLP_*HEADERS`). For a collector that needs auth headers, set its endpoint with `T3FORK_OTLP_*_URL` plus `T3FORK_OTLP_HEADERS`, or with `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_<SIGNAL>_ENDPOINT` plus the matching `OTEL_EXPORTER_OTLP_[<SIGNAL>_]HEADERS`.
