# Edge worker

`worker.js` proxies requests to the `ORIGIN_HOST` binding and authenticates the
origin pull with the secret `EDGE_TOKEN` binding. Configure both in your own
environment. Review the Worker and API CORS policies together.

`deployment.example.json` illustrates the configuration shape. The configuration
reader uses this example when `deployment.json` is absent. Keep real account
values and secrets outside version control.
