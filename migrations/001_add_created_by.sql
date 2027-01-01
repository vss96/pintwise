-- existing-column: pint_entries.created_by
-- Existing databases: track which client added each entry so phrase holders
-- can delete only their own entries. Fresh installs get this from schema.sql.
ALTER TABLE pint_entries ADD COLUMN created_by TEXT;
