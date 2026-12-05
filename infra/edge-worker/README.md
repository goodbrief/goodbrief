# Edge worker

`worker.js` proxies requests to the `ORIGIN_HOST` binding and authenticates the
origin pull with the secret `EDGE_TOKEN` binding. Configure both in your own
environment. Review the Worker and API CORS policies together.

`deployment.example.json` illustrates the configuration shape. The configuration
reader uses this example when `deployment.json` is absent. Keep real account
values and secrets outside version control.

### Optional per-IP rate limits

Configure the following Workers Rate Limiting bindings with a 60-second period
and a unique integer namespace ID (encoded as a string) per binding.

| Binding | Requests per minute | Requests counted |
| --- | ---: | --- |
| `OAUTH_REGISTER_LIMIT` | 5 | Client registration POST |
| `OAUTH_TOKEN_LIMIT` | 30 | Token POST |
| `OAUTH_AUTHORIZE_LIMIT` | 30 | Authorization GET or HEAD |
| `AUTH_LIMIT` | 20 | Separate counters for profile reads, profile writes, approval/denial links and other auth POSTs |
| `SECURITY_LIMIT` | 20 | Separate counters for account-security reads and ceremonies |
| `NEWSLETTER_LIMIT` | 120 | Newsletter delivery POST |

The Worker keys on Cloudflare's `CF-Connecting-IP`. Requests lacking that header
share an unknown-client counter. Cloudflare counts approximately per location.
Preflights use the existing CORS policy. A denied request gets JSON with HTTP
429 and `Retry-After: 60`. A missing or unavailable binding warns once per
binding per isolate and forwards the request through the usual origin checks.
See the [Workers Rate Limiting API](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/).
