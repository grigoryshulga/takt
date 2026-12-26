# Naming

Rules for object and identifier names. Prefix schemes vary between teams — if
the project defines its own, follow that; the scheme below is a common default.

## Repository object prefixes

SAP reserves namespaces by first letter; customer objects live under `Z`/`Y`.
Keep the separator style consistent (one `_` between words, none right after the
namespace letter).

| Object                                   | Convention                    | Example                           |
| ---------------------------------------- | ----------------------------- | --------------------------------- |
| package, function group, function module | `z`, `_` between words        | `zorder_processing`, `zread_text` |
| class                                    | `ZCL_`                        | `zcl_order_service`               |
| exception class                          | `ZCX_`                        | `zcx_order_failed`                |
| interface                                | `ZIF_`                        | `zif_log_appender`                |
| local class / local test class           | `LCL_` / `LTC_`               | `lcl_amount_reader`               |
| method                                   | verb phrase                   | `send_message`, `get_type`        |
| DDIC structure / table / range table     | suffix `_S` / `_T` / `_RAN_T` | `order_s`, `orders_t`             |

## Code object prefixes

A common Hungarian-style scheme: one character for scope, one for the value
kind, then `_`.

| Position | Meaning                                                                                                    |
| -------- | ---------------------------------------------------------------------------------------------------------- |
| 1        | `l` local, `g` global, `a` attribute, `i` import, `e` export, `r` returning, `c` or `e` changing parameter |
| 2        | `v` scalar, `s` structure, `t` table, `r` range, `o` object reference                                      |
| 3        | `_`                                                                                                        |

`lv_order`, `ls_header`, `lt_items`, `lo_service`, `av_object`, `et_items`,
`rs_result`. Constants can use `c_`, a typed prefix such as `cv_` or `cs_`,
`lc_` (in existing conventions), or `const_`.
Use `_s` for structure types, `_t` for table types, and `_ran_t` for range
types in `TYPES` (these suffixes do not apply to scalar type aliases).
Report parameters `p_`, select-options `so_`. Field-symbols follow variable
rules: `<lv_line>`, `<gt_orders>`.

## Naming intent

The name, not a comment, should explain the code.

- Reveal intent; if a name needs a comment, rename it.
- No disinformation: a create method is `create_order`, not `init`.
- No jokes (`kill_them_all` → `delete_items`).
- No redundant context: inside `zcl_business_partner_address`, `mv_zip_code`
  beats `mv_partner_zip_code`.
- Use solution-space terms (patterns, algorithms) first, then task-space terms
  (`account`, `ledger`).
- Use a shared domain vocabulary and the same word for the same concept
  (`read`, not read/retrieve/query interchangeably). Prefer a business term over
  the raw DDIC field name — `plant`, `material`, `delivery` — but keep whatever
  vocabulary the codebase already uses.
- Plural for collections (`countries`, not `country`).
- Pronounceable; avoid abbreviations. When unavoidable, use the same
  abbreviation everywhere. Established exceptions: `i18n`, `l10n`, `g11n`.
- Classes/interfaces are nouns, methods/functions are verbs; boolean methods use
  `is_`/`has_`.
- Avoid generic/weasel words: `Utility`, `Common`, `data`, `object`, `info`.
- Declare variables before their first meaningful use and as close to it as the
  surrounding procedure scope permits. Do not move a declaration across a
  branch, loop or `TRY` merely for visual proximity: its lifetime and
  initialisation semantics may change. In this 7.02 profile, use an explicit
  declaration before first use; inline declarations are not supported.
- Use `LIKE LINE OF <table>` for a work area so a table type change stays local.
- Fill the "Description" field for every object (types, tables, FM parameters,
  classes/interfaces, methods, attributes, programs, message classes).
