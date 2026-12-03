# Working on GoodBrief

Read [local development](docs/local-development.md) before running the application.
Use the checked-in lockfiles, install with lifecycle scripts disabled and preserve
the dependency checks. Run the relevant tests, typecheck and build after changes.

Keep API, UI and MCP validation consistent. Derive identity from authenticated
context, check ownership and keep credentials and personal data out of fixtures.
Use the [adapter interface](docs/adapters.md) for optional sources.

Contributions currently use issues. Follow [CONTRIBUTING.md](CONTRIBUTING.md)
and report security concerns through [SECURITY.md](SECURITY.md).
