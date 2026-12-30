# Project option page bindings

Every normalized nested options page carries both its Project ID and the ID of
the field whose options it contains. `readProjectInventory` compares both
identities on every page in the field's pagination stream before adding any
option to the inventory. A missing or different field ID rejects the entire
read, including when the mismatch appears after a valid first page. This keeps
identical option names in separate fields associated with their own option IDs.

The injected source is responsible for normalizing external responses into
pages with this explicit field binding. This contract does not add field
creation, transport behavior, generated schemas, authorization, or writes.
