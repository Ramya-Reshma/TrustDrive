-- The language a person wants to read in. Null until they choose one.
alter table identity.users add column locale text check (locale in ('en', 'ta'));
