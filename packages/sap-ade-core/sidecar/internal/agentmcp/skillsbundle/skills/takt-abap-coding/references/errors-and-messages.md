# Messages and exceptions

## Messages

- Use a message class, not literal text in `MESSAGE`; literal text loses the
  long text and translation workflow.
- Make messages findable: reference the message number through a constant, not a
  variable, so where-used search works.

```abap
constants lc_msgno type sy-msgno value 001.
message id 'ZMY_MESSAGES' type 'I' number lc_msgno.
" or directly
message i001(zmy_messages).
```

- Never use message number `000` — some standard/custom code treats it as
  initial and mishandles it.
- Use `&1`..`&4` placeholders, not bare `&`; translators cannot reorder an
  anonymous placeholder.
- To log or collect messages without touching the GUI, use `MESSAGE ... INTO`
  and store the result (e.g. via a log class or into a `BAPIRET2` table).

### Managing message classes (`MSAG`) via DDIC API

When creating, updating, or deleting a customer message class (`Z*` / `Y*`, max
20 characters), use the DDIC operations (`sap_read_ddic`, `sap_preview_ddic`,
`sap_write_ddic`, `sap_delete_ddic` with `type: "MSAG"`) — typically as steps
in `sap_pr_commit` after DDIC definitions and before referencing code. Writes
and deletes require the `messageClassWrite` bridge capability (`Z_MCP_WRITE_MSAG`).

- **Payload shape (`tables`):** only `T100A` (1 header row: `ARBGB`,
  `MASTERLANG`, `STEXT` ≤ 60 chars) and optional `T100` (messages in ascending
  `MSGNR`: `SPRSL`, `ARBGB`, `MSGNR`, `TEXT` ≤ 73 chars). Extra sections or
  fields (translations, long texts, `T100U-SELFDEF`) are rejected (`400`).
- **Master language only:** creating sets the logon language; replacing forbids
  changing `MASTERLANG` or writing rows with another `SPRSL` (`400`). Use
  `sap_read_message_class` for read-only inspection in an explicit language.
- **Numbering & transport:** `MSGNR` accepts 1–3 digits and is zero-padded to 3
  digits (`1` → `001`); duplicates are rejected. Creating in `$TMP` is not
  supported — supply a transportable package and `X-SAP-Transport`. Updates and
  deletes require the quoted `If-Match` ETag from `sap_read_ddic` and omit
  `X-SAP-Transport` only for existing `$TMP` message classes.
- **Deletion & removals:** `PUT` replaces the full message list (removed
  numbers are deleted across languages; untouched translations and long texts
  are preserved). Deleting a message class or message referenced in code (`CROSS`
  kind `N` confirmed in source) or having long text fails with `409` listing
  the blocking locations.

## Exception classes

- Use class-based exceptions instead of return codes and classic exceptions.
  They carry structured error detail, chain, and the IDE reminds callers to
  handle them.
- Exceptions are for unexpected errors, not for ordinary control flow (they are
  slow — they collect context) and not as existence flags.
- Define your own superclass per exception family, so callers can catch your
  exceptions precisely.
- One exception type per method interface; if callers need to distinguish
  situations, add subclasses (or an `error_code`), not more exception
  parameters.
- Do not leave `TRY` without `CATCH` or `CLEANUP`.
- Do not write an empty `CATCH` block (handle, log, or re-raise intentionally),
  and do not catch and re-raise without wrapping (`previous = ...`) when
  crossing boundaries.
- Wrap exceptions from external components in your own type, and build an
  exception chain (`previous = ...`) so the cause survives across layers.
- When working with return-code / classic-exception code, propose conversion to
  class-based exceptions rather than propagating the old style. Make that
  refactoring only when it is explicitly within the approved task scope.
- Some base exception classes need an extra extension-point step for
  `message ... TYPE 'E'` to work in a subclass; check the base class docs.
