# GoodBrief

A personal data pipeline for the sources you follow.

GoodBrief collects articles and documents, organizes them into a searchable library
and runs customizable workflows for research, monitoring and recaps. Its MCP
server gives authorized clients access to library data and workflow tools.

The hosted app is invite-only. GoodBrief runs on Google Cloud, and a guided
Google Cloud setup is being documented. GoodBrief targets Google Cloud only. To use
another cloud, fork it and port it yourself (MIT); other clouds are not supported.

## Architecture

GoodBrief runs on Google Cloud. Firebase Hosting serves the reader, and a Google HTTPS load balancer routes requests to the Cloud Run API. Cloud Run also hosts the PDF parser and the recap worker. Cloud SQL for PostgreSQL stores library records, Firebase Authentication handles sign-in, and Cloud Storage holds files. Cloud Scheduler triggers scheduled work, Cloud Tasks delivers story runs, and Secret Manager and Cloud KMS protect credentials. See [architecture and data flows](https://docs.goodbrief.co/self-host/architecture/).

Follow the [Google Cloud install guide](https://docs.goodbrief.co/self-host/install-guide/) to set up a new project. To let a coding agent guide you, paste the [install prompt](https://docs.goodbrief.co/self-host/install-prompt/).

See the [documentation](https://docs.goodbrief.co) (source in [docs-site/](docs-site/)), [contribution guide](CONTRIBUTING.md) and [MIT license](LICENSE).
