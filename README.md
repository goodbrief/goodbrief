# GoodBrief

A personal data pipeline for the sources you follow.

GoodBrief collects articles and documents, organizes them into a searchable library
and runs customizable workflows for research, monitoring and recaps. Its MCP
server gives authorized clients access to library data and workflow tools.

The hosted app is invite-only. You can install GoodBrief in your own Google Cloud
project. Use the [install guide](docs-site/src/content/docs/self-host/install-guide.md)
or paste the [coding-agent prompt](docs-site/src/content/docs/self-host/install-prompt.md)
from a checkout of the public commit you want to run.

## Architecture

GoodBrief runs on Google Cloud. Firebase Hosting serves the reader, and a Google HTTPS load balancer routes requests to the Cloud Run API. Cloud Run also hosts the PDF parser and the recap worker. Cloud SQL for PostgreSQL stores library records, Firebase Authentication handles sign-in, and Cloud Storage holds files. Cloud Scheduler triggers scheduled work, Cloud Tasks delivers story runs, and Secret Manager and Cloud KMS protect credentials. See [architecture and data flows](https://docs.goodbrief.co/self-host/architecture/).

Keep instance settings in a private config-only layer pinned to that commit.
The [install config](docs-site/src/content/docs/self-host/install-config.md) supplies
per-workload settings. The public source also includes trusted extension interfaces
and an [experimental data-driven adapter engine](docs-site/src/content/docs/adapters/definitions.md).

See the [documentation](https://docs.goodbrief.co) (source in [docs-site/](docs-site/)), [contribution guide](CONTRIBUTING.md) and [MIT license](LICENSE).
