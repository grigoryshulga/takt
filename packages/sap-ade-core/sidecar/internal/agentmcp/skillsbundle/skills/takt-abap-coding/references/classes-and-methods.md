# Classes, methods and design

## Classes

- Minimise static classes/methods: they cannot be mocked, injected or
  polymorphic. Justified for stateless helpers, a global singleton, or a
  factory.
- Prefer composition over inheritance. Deep hierarchies break the Liskov
  substitution principle and make refactoring expensive.
- Avoid friend classes — they break encapsulation and widen the surface you must
  reason about.
- Use interface references when the caller only needs interface behaviour.
- Prefer global classes; local classes are thin helpers that delegate the real
  logic, never the home of business logic.
- Keep a small interface. Hundreds of methods/attributes signal more than one
  responsibility.
- Mark a class `FINAL` unless it is designed for inheritance.
- Make constructors public when direct construction is the intended API. Use
  `CREATE PRIVATE`/`CREATE PROTECTED` deliberately for factories, singletons or
  controlled inheritance; do not use optional constructor parameters merely to
  emulate overloads.
- Do not introduce public attributes by default; expose behaviour or a query
  method instead. Existing framework contracts may require them, so changing an
  existing public attribute is an API/refactoring decision.

## Methods

- Keep them short — screen-sized. The ABAP guideline limit is roughly 150
  statements and cyclomatic complexity `<= 20`; aim far lower. Static analysis
  (SCI metrics) shows offenders.
- Split methods instead of adding optional parameters or a boolean parameter —
  both signal more than one responsibility.
- Define an interface at a stable boundary where substitution, testing, or a
  consumer contract benefits from it; do not create an interface by reflex.
- One thing well: few cohesive inputs, avoid boolean parameters when separate
  operations express intent better, and avoid logical
  blocks that could be extracted. A name containing _and_/_or_/_if_ is a hint
  the method does more than one thing.
- Separate business logic from input validation and from error handling.
- Raise exceptions as early as possible; later checks are harder to interpret.
- Use `RETURN` to leave a method, not `CHECK` (its behaviour differs inside
  loops). `CHECK` is acceptable only at the very start for input validation.

## Parameters

- Avoid the preferred parameter — the reader cannot tell which parameter it is
  without opening the signature.
- Minimise importing parameters (about three); group related inputs into a
  structure or object.
- Prefer one cohesive result. Multiple output parameters can be appropriate for
  an atomic operation, but a dedicated result structure is often clearer.
- Prefer `RETURNING` over `EXPORTING` for a functional result when it improves
  the API. Do not mix `RETURNING` with `EXPORTING` or `CHANGING` in the same
  method. Profile hot paths rather than rejecting large tables by rule: ABAP
  may share complex values internally, but the release and actual mutation
  pattern determine the cost.
- Always clear or overwrite `EXPORTING` parameters — the runtime does not.
- Do not use the same variable as importing and exporting without pass-by-value;
  the exporting parameter is cleared at the start.

## Calls

- Use the functional call instead of procedural `CALL METHOD` (except dynamic
  calls).
- Do not use `RECEIVING`; assign the returning value.
- Omit `EXPORTING` when possible, omit the parameter name for a single
  parameter (unless an explicit name resolves call-site ambiguity), omit `me->`
  for own instance methods.

## Design principles

- KISS (keep it short and simple), SoC, YAGNI, DRY, SOLID, GRASP, Law of Demeter.
- Use design patterns deliberately; they are vocabulary, not decoration.
- Prefer OOP over procedural code. Procedural code is acceptable only where OOP
  is impossible (screen logic, FI substitutions, RFC, parallel processing) —
  wrap it in classes.
- Separate presentation from business logic: a report contains only screen
  logic; the model must not depend on the UI. Extract real logic into classes so
  it can be reused and unit-tested.
