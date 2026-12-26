# Control flow

## Conditions

- Prefer positive conditions; a negated `if` is hard to read. When converting,
  do not leave an empty positive branch.
- Avoid Yoda conditions (`lv_x = 1`, not `1 = lv_x`).
- Use graphic comparison operators (`=`, `>`, `<=`, `<>`) instead of
  `EQ`/`GT`/`LE`/`NE`.
- Use `IS NOT` instead of `NOT IS`: `if var is not initial.`.
- Decompose complex conditions into intermediate boolean variables, and
  encapsulate conditions that repeat (or that are simply non-trivial) in a
  method — even a single-use condition reads better as `is_retry_eligible( )`
  than as a five-clause expression.
- Remove empty conditional blocks and needless parentheses; never duplicate the
  same branch body.
- `CASE`: when a branch body grows, extract it into a method. Keep `WHEN OTHERS`
  last.
- Keep nesting shallow (guideline `<= 4` levels); deep nesting is what forces
  the extractions above.
- When a condition selects behaviour by type/status, consider polymorphism
  (subclasses each owning one branch) instead of a growing `CASE`/`if` chain.
