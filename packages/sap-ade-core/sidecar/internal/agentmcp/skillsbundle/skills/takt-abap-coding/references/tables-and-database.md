# Internal tables and database access

## Internal tables

- Do not use tables with a header line (obsolete).
- Explicitly type every internal table's kind (`STANDARD`, `SORTED`, or
  `HASHED`) and key. Do not use `WITH EMPTY KEY` in ABAP 7.02 (7.40+ syntax);
  use `WITH DEFAULT KEY` only when a DDIC or API contract genuinely requires
  default-key semantics.
- Internal table indexing starts at `1` (`0` is invalid).
- Check `sy-subrc` immediately after `READ TABLE`.
- Pick the access method in loops:
  - into a structure — narrow row, read-only (copying is slow on large data);
  - `ASSIGNING <fs>` (field-symbol) — wide/nested rows or when modifying;
  - `REFERENCE INTO` — wide/nested rows when a reference must be passed on.
- Pick the table type:
  - `hashed` — repeated reads by a complete unique key; choose it when order and
    index/range access are unnecessary;
  - `sorted` — reads by complete or leading partial key and ordered traversal;
    account for the insertion cost of maintaining sort order;
  - `standard` — order and read speed not critical.
- Secondary keys help, but an unnoticed key can cause surprises; treat them
  deliberately.
- Use `COLLECT` with care: the result depends on the row structure and primary
  key, so it is hard to read and brittle to structure changes. Numeric key
  fields may be summed unless the key is explicit.
- Use `READ TABLE` instead of `LOOP AT ... EXIT` to fetch one row.
- Prefer `LOOP AT ... WHERE` when the predicate directly expresses the selected
  rows; retain an inner `IF` when it makes the logic, `sy-tabix` use, or table
  mutation clearer.

## Open SQL

- Prefer Open SQL to Native SQL: it is syntax-checked, database-independent and
  integrated with ABAP.
- `FOR ALL ENTRIES`: always check that the driver table is not empty (otherwise
  the `WHERE` is ignored); remove duplicates when it matters.
- `SELECT SINGLE` only when specifying the full primary key; otherwise use
  `SELECT ... UP TO 1 ROWS` with a deterministic `WHERE` or `ORDER BY`
  selection.
- In this 7.02 profile, keep classic Open SQL clause order (`INTO` before `FROM`);
  review clause order explicitly because formatting preserves existing syntax.
- Do not pass `MANDT` manually in Open SQL conditions, and avoid
  `CLIENT SPECIFIED` unless explicitly required by the task.
- Check `sy-subrc` immediately after `SELECT`, `AUTHORITY-CHECK`, and DML
  statements (`INSERT`, `UPDATE`, `MODIFY`, `DELETE`).
- Use full database table names in `FROM`, `JOIN`, and field qualifiers;
  do not introduce table aliases. A self-join needs distinct source identities:
  surface that conflict for an explicit design decision rather than producing
  an ambiguous query.
- Give every explicitly selected field a meaningful `AS` alias matching its
  target component. These are column aliases, not table aliases. Select only
  needed fields.
- Prefer `INTO CORRESPONDING FIELDS OF` (or `... OF TABLE` for an internal
  table) so aliases express the mapping. Verify the target type and all names
  before changing existing positional assignments; this is a semantic edit.
- Classic column aliases and corresponding-field mapping are available in 7.02;
  see SAP's [selection documentation](https://help.sap.com/saphelp_gbt10/helpdata/en/fc/eb3990358411d1829f0000e829fbfe/content.htm)
  and [target-area documentation](https://help.sap.com/saphelp_gbt10/helpdata/en/fc/eb39eb358411d1829f0000e829fbfe/content.htm).
  Keep field lists blank-separated; do not introduce host escapes (`@`),
  `FIELDS`, or newer SQL expressions in this profile.

## Golden rules

- Find records cheaply: constrain `WHERE` on key or index fields, avoid leading
  `%` in `LIKE`, do not skip index fields, prefer positive conditions, avoid
  `CP`/`BT` ranges where possible.
- Reduce round trips: `SELECT ... INTO TABLE` / `APPENDING TABLE` instead of
  `SELECT SINGLE` in a loop; `INSERT FROM TABLE`, `DELETE FROM ... WHERE`
  instead of per-row statements; choose `JOIN`, `FOR ALL ENTRIES` or a staged
  query from semantics, cardinality, indexes and the target release; consider
  buffering; aggregate on the database.
- Reduce data volume: only the fields you need, only the rows you need, no
  `DELETE` after a `SELECT` just to trim, `UPDATE ... SET` for partial changes.
- One date/time storage concept per model (TIMESTAMP or `DATS`/`TIMS`, not both).
- New table fields should be initialised (`Initial value` / `NOT NULL`) so
  inequality comparisons behave predictably.
- Run SAP Code Inspector or ATC checks (`sap_atc_check` when available); they
  flag many of these issues.
