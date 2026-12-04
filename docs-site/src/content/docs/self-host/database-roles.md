---
title: "Who owns the database schema?"
description: "Initialize a fresh Cloud SQL database and apply GoodBrief schema upgrades with separate owner and runtime roles."
answer: "An operator restores the schema as its owner. The API and recap job connect through a separate login that can read and write application data. Existing installations keep their current database configuration."
---

## Initialize a fresh database

Use a dedicated, empty PostgreSQL database with an empty `public` schema. Connect as its database owner, with permission to create roles and grant membership. Use a patched psql client that supports the baseline dump’s `\restrict` command. Run these commands from the repository root. The database, role and login names below are placeholders.

1. Select the operator connection through your usual psql connection settings. Run the role script against the new database.

   ```sh
   psql -X -d example_database \
     -v owner_role=example_owner -v runtime_role=example_runtime \
     -f tools/db/roles.sql
   ```

   Both role names are required. Choose distinct names of up to 63 lowercase letters, digits and underscores, starting with a letter. Use dedicated roles for this database. The script creates two roles without login privileges and grants the operator membership in the owner role. It restores `tools/dev/schema.sql` as that owner and sets permissions in one transaction. An error rolls the transaction back. A repeat with the same names retains data and reapplies grants. Run it only for installations initialized this way.

2. Give the API and recap job an unprivileged login that inherits the runtime role. For a password login, run the following in the operator’s psql session. The password prompt keeps the password out of command history.

   ```sql
   CREATE ROLE example_login LOGIN INHERIT;
   \password example_login
   GRANT example_runtime TO example_login;
   ```

   For Cloud SQL IAM database authentication, register the IAM database user and grant its PostgreSQL login the runtime role. The connection must supply a valid IAM token or use a connector configured for automatic IAM database authentication. GoodBrief’s pool accepts the configured connection credentials. It does not refresh IAM tokens itself. Cloud SQL can grant built-in password users administrative privileges by default. Check the login’s attributes and memberships before using it. Give the application login only the runtime role and keep owner membership with operators. [Cloud SQL database users](https://cloud.google.com/sql/docs/postgres/users) and [IAM authentication](https://cloud.google.com/sql/docs/postgres/iam-authentication)

3. Connect with the application login and check its effective privileges. The first column should be true and the remaining columns false.

   ```sql
   SELECT has_table_privilege(current_user, 'public.auth_passkeys', 'SELECT') AS can_read,
          has_schema_privilege(current_user, 'public', 'CREATE') AS can_create,
          has_database_privilege(current_user, current_database(), 'TEMPORARY') AS can_create_temp,
          pg_has_role(current_user, 'example_owner', 'MEMBER') AS can_assume_owner;
   ```

4. Configure the existing database connection for the API and recap job with that login. The runtime role has database connection and schema usage, table SELECT, INSERT, UPDATE and DELETE, sequence USAGE and SELECT, and function EXECUTE. The script removes public schema creation and database temporary-table creation from public access. Startup reads the MFA tables, and workers use PostgreSQL advisory locks. [GoodBrief architecture](/self-host/architecture/)

## Apply a schema upgrade

1. Back up the database and read the release’s schema and rollback instructions. Use the operator connection and select the same schema owner for all upgrade DDL. For a transactional upgrade, replace the example file path with the release’s reviewed SQL file.

   ```sh
   psql -X -1 -v ON_ERROR_STOP=1 -d example_database \
     -c 'SET LOCAL ROLE example_owner' -f path/to/reviewed-upgrade.sql
   ```

2. The owner’s default privileges give the runtime role access to new tables, sequences and functions in `public`. Verify the changed queries with the application login before starting the upgraded API and recap job. The full baseline is for first initialization. Apply individual release changes to a populated database.
