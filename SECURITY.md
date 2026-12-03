# Security policy

### Report a vulnerability

Use **Security → Report a vulnerability** on the GoodBrief repository. The report opens a private conversation with the maintainer. [Private reporting form](https://github.com/goodbrief/goodbrief/security/advisories/new)

If GitHub private reporting is unavailable or you cannot use GitHub, contact security@goodbrief.co. Use the subject “GoodBrief security report” and ask for a private transfer channel if your evidence is sensitive. Keep vulnerability details out of public issues, discussions and pull requests. Public issues are for ordinary bugs and feature requests.

### Supported versions

The latest stable public release receives security fixes. Until the first stable release, the default branch is the supported code line. Reports against the default branch are welcome at any time. For an older release, include the affected version and whether the issue persists on the supported line. The maintainer may identify other affected releases in a security advisory. Self-hosted operators are responsible for applying updates.

### Scope

Report security flaws in the published GoodBrief application, API, MCP tools and authorization, data pipeline, file processing, build or release process, or documented default self-hosted configuration. Include the affected release or commit. Reports about the invite-only hosted GoodBrief service are welcome through the same private channel. Mark the report “hosted” and give the affected feature and approximate time.

For self-hosted installations, test only an instance you own or have permission to assess. Report a deployment-specific configuration problem privately to its operator. If a GoodBrief defect or a documented default contributed, report that part here too. For the hosted service, use only your own invited account and synthetic data. An invitation gives access to the app, not permission to examine other accounts, provider infrastructure or unrelated services.

### What to include

Describe the expected protection, what you observed, who could be affected and the conditions needed. Useful reports include a concise sequence from your own test, the component or route, version, client and relevant configuration. Redacted screenshots or a minimal synthetic example are sufficient. Useful topics include account isolation, unintended MCP permissions, OAuth consent or revocation, credential exposure, unsafe file handling and release integrity.

Keep credentials, signed links, personal identifiers, private content and unredacted logs out of the report. If you encounter someone else's data, stop, avoid collecting more, and describe the exposure in general terms. A report can be actionable without a demonstration against the hosted service.

### Response and disclosure

The maintainer aims to acknowledge reports within three business days and provide an initial assessment or a request for more information within ten business days. For accepted reports, expect an update at least every fourteen calendar days until resolution or an agreed handoff. Indicate suspected active abuse in the first line so the maintainer can prioritize containment.

The maintainer will coordinate a disclosure date, prepare a fix or mitigation, and publish an advisory with affected versions and upgrade guidance when appropriate. These are response targets. Fix timing depends on impact and scope. If an acknowledgment is overdue, use the private fallback. Credit is optional and will be published only with your permission.

### Good-faith research and safe harbor

The project welcomes good-faith research within the scope above. Use the minimum activity needed to document an issue, respect privacy and communicate privately while a fix is coordinated. Avoid service disruption, bulk scanning of the hosted service, social engineering, changes to other people's data and attempts to retain access. If you are unsure whether a test is within scope, ask through the private channel first.

For research conducted in good faith within this policy, the project considers the activity authorized to the extent of its authority and will not initiate legal action against you for that activity. This commitment covers the project. Other operators, providers and third parties control their own systems and rights.

### Rewards

GoodBrief does not operate a bug bounty or promise payment for reports.
