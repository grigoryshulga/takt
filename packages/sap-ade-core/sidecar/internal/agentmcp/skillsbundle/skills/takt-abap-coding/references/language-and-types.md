# Language and data types

Assignments, numeric/character types, booleans and constants. This skill targets
ABAP 7.02: do not introduce string templates (`|...|`), constructor expressions,
inline declarations, `CORRESPONDING #( ... )`, `line_exists`, or `xsdbool`.
The classic `MOVE-CORRESPONDING` statement remains supported.

## Assignments and conversions

ABAP converts implicitly between different types and raises an exception when no
conversion exists or a value is out of range. Conversions also happen inside
arithmetic and comparison expressions. Avoid implicit conversions; when the
value is unpredictable, handle the exception.

```abap
" anti-pattern: a conversion on every loop iteration
data index type n length 4.
do ... times.
  index = sy-index - '1'.
enddo.

" unpredictable range -> guard it
if divisor <> 0.
  result = dividend / divisor.
endif.
try.
  substring = text+offset(length).
catch cx_sy_range_out_of_bounds.
endtry.
```

A conversion that "works" but is unreadable is still a defect:
`num_text = '4 apples + 2 oranges'` leaving `42` relies on rules nobody reads.

## Numeric types

- Choose the type deliberately; `f` (float) only when rounding is not
  business-critical.
- Calculation type priority: any `decfloat16/34` → `decfloat34`; any `f` or `**`
  → float (rounding risk); otherwise `p` → `int8` → `i`.

## Strings

- Use `` ` `` for string literals and `'` for char literals; mixing them adds
  conversions and hides trailing-space behaviour (`` ` ` `` is a space, `' '` in
  a comparison can collapse to empty).
- In 7.02, assemble text with `CONCATENATE` or explicit assignment. Keep text
  literals and variables visually distinct, and avoid hidden conversions.
- Avoid repeated string concatenation in loops unless profiling establishes that
  it is safe for the target runtime.

## Booleans

- Prefer `abap_bool` with `abap_true`/`abap_false`. In classic code, declare
  `type-pools abap.` when the object does not already make these names
  available. Retain `boole_d`, `xfield`, or `char1` where a DDIC, dynpro, BAPI,
  RFC, or other external interface contract requires that exact type; do not
  introduce a new untyped `char1` flag merely for application logic.
- Name boolean variables as questions: `lv_is_active`, `lv_has_entries`.
- Compare against `abap_true`/`abap_false`; avoid `space`, `'X'` and
  `is initial` for logic.
- In 7.02, assign `abap_true` or `abap_false` explicitly. Do not introduce
  `xsdbool( )`; `boolc( )` returns `string`, so use it only when that type is
  wanted and account for its trailing-space comparison behaviour.
- A boolean that is drifting towards a third state needs an enumeration, not a
  second flag.

## Constants

- Always fully type `CONSTANTS` (do not rely on incomplete generic types such as
  bare `c`, `n`, or `p` without explicit length/decimals or a `TYPE` reference).
- No hardcoded literals: `cl_abap_typedescr=>typekind_date`, not `'D'`.
- Group constants in a class, not in a "constant interface" — an interface is
  for types and behaviour, and constant interfaces pollute the namespace.
- Do not use `icon_*` constants as statuses; give the status its own constant
  and a separate method for its icon representation.
