# Practices, functions and environment

## Boy-scout rule and gradual refactoring

Leave the code at least as clean as you found it, inside the task you are
already doing — for example, rename a misleading variable, split a method you
had to understand, or replace an obsolete statement you touched — **only after
the user explicitly agrees to that cleanup**. Do not treat the boy-scout rule as
standing approval: even a small refactoring can affect transports, test scope,
or change-management requirements. Large architectural refactoring is always a
separate, planned activity; do not let the boy-scout rule expand the current
task into one. Always report opportunities discovered in the touched code, but
do not make those changes without that approval.

## Reports and structure

- A report contains only the code that cannot live in OOP — screen logic. Real
  business logic goes into classes so it can be reused and tested.
- Separate presentation from business logic and from data access.
- Fill the "Description" field for every object, including parameters and
  exceptions.

## Function modules and RFC

- One function group per maintenance view; do not put ordinary function modules
  in a view's function group (confuses readers and static checks).
- Do not use `TABLES` parameters or global parameters in function modules (or
  `TABLES` in `FORM`s) — obsolete, they carry a header line or hidden state and
  cause logic errors. Exception: search helps and other standard places that
  require `TABLES`.
- Declare every documented classic exception of a called function module and,
  where appropriate, `OTHERS`. Then handle `sy-subrc` deliberately — map,
  raise, log, or return an error. `OTHERS` is a fallback, not permission to
  ignore failures, and it does not remove the need to review changed SAP APIs.
- RFC calls must declare the system exceptions:

```abap
exceptions
  system_failure        = 1
  communication_failure = 2
  resource_failure      = 3.
```

## Comments, pragmas, and environment conventions

These practices and organisation-specific rules apply across objects (adapt
environment conventions to the project):

- Prefer ABAP 7.02 pragmas (`##SUBRC_OK`, `##NEEDED`, `##NO_TEXT`,
  `##NO_HANDLER`) over legacy pseudo-comments (`#EC CI_SUBRC`, `#EC NEEDED`,
  `#EC NOTEXT`, `#EC NO_HANDLER`).
- Write comments that explain _why_, not _what_; avoid trailing prose comments
  and do not leave commented-out code.
- Use `CALL TRANSACTION` only with `WITH AUTHORITY-CHECK`.
- Review explicit message construction that reads or populates `sy-msg*` fields
  (`sy-msgid`, `sy-msgno`, `sy-msgty`, `sy-msgv1`..`4`, `sy-msgli`) manually.
- Use system variables (`sy-*`) correctly rather than shadowing them; do not
  overwrite `sy-` fields outside explicit message construction.
- Do not hardcode a memory ID in `EXPORT`/`IMPORT`; use a named constant.
- Put feature toggles in the project's switch framework rather than ad-hoc flags
  tables.
- Generate keys via number ranges (`SNRO` / `NUMBER_GET_NEXT`), not manual
  counters.
- Do not copy standard programs; use an extension point, BAdI or a user exit.
- Follow the project's transport and object-naming rules.
