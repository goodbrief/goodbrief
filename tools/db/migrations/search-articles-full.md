# Full-text article search

Fresh databases initialized from the schema baseline exclude articles from the
searching owner's classifieds feeds, including matches in transcripts and chat.
For an existing database on the previous definition, connect as the function
owner and apply the upgrade from the repository root.

```sh
psql -X --set ON_ERROR_STOP=1 --single-transaction --file tools/db/migrations/search-articles-full.up.sql
```

To include classifieds articles in this search again, restore the previous
definition. Both scripts preserve the function signature and existing grants.

```sh
psql -X --set ON_ERROR_STOP=1 --single-transaction --file tools/db/migrations/search-articles-full.down.sql
```
