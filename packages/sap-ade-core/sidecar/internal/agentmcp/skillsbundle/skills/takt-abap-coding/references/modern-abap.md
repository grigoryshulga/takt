# ABAP 7.02 and legacy statements

This skill supports classic ABAP 7.02 syntax only. Do not introduce inline
declarations, constructor expressions, string templates, the constructor
expression `CORRESPONDING #( ... )`, `line_exists`, `xsdbool`, `WITH EMPTY KEY`,
7.40+ chaining patterns, procedural keywords inside functional method calls, or
7.40+ functional built-ins such as `condense( )`. Declaration chains
(`DATA:` / `CONSTANTS:`) are acceptable. `to_upper( )` is available in 7.02,
but use the corresponding classic statement syntax where it is clearer:

```abap
condense lv_message.
translate lv_message to upper case.
send_text( lv_message ).
```

`MOVE-CORRESPONDING source TO target.` is a classic statement and remains
available in the 7.02 profile; only the newer `CORRESPONDING #( ... )`
constructor expression is excluded.

## Obsolete statements and task scope

- Do not add obsolete statements or APIs to new code.
- Do not declare `TABLES` locally inside procedures (`METHOD`, `FORM`,
  `FUNCTION`), and do not use external `PERFORM ... IN PROGRAM` calls.
- When work exposes an obsolete construct, report it and propose a separately
  scoped cleanup. Do not refactor it as incidental work unless the user has
  explicitly approved that cleanup.

## Scope

- Give variables, methods and attributes the smallest possible scope. More
  scope means tighter coupling.
- Reduce globals, public methods and public attributes.
- Declare variables near their first use, not all at the top of the method. This
  keeps the declaration's context visible and makes dead variables obvious.
  Moving declarations can change scope and loop initialisation; review this
  manually.

## Risky constructs

- Avoid `ASSIGN ('(PROGRAM)VARIABLE') TO` — it reaches into another program's
  memory and silently breaks when that program changes. Prefer an explicit
  parameter or interface. If session-scoped exchange is genuinely required,
  a documented `EXPORT`/`IMPORT` memory ID held in a named constant is safer,
  but still creates hidden state and must not become a general integration API.
- Dynamic constructs (dynamic `SELECT` field list/`WHERE`, `LOOP AT ... WHERE
  ( )`, dynamic method calls) raise exceptions the compiler will not warn about.
  Read the documentation and handle the exceptions.

```abap
select (lv_fields)
  into table lt_tab
  from (lv_table)
  where (lv_where).
call method (class_name)=>(method_name).
```

## select-options

Bind a select-option to a typed variable or DDIC field:

```abap
data gv_matnr type matnr.
select-options so_matnr for gv_matnr.
" or
tables mara.
select-options so_matnr for mara-matnr.
```

Not `for (mara-matnr)`: that creates generic 45-char `low`/`high`, with no
search help and no conversion exit.

## Macros

Do not use macros for business logic. They cannot be debugged, their parameters
are untyped, the IDE cannot navigate them, and refactoring is manual. Use methods
instead. An exception requires a real, unavoidable technical advantage and
explicit project approval. Keep any approved exception narrowly scoped to the
affected file and record the rationale in review or a source comment.
