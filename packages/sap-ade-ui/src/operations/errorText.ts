export function operationErrorMessage(
  error: unknown,
  fallback = "Не удалось выполнить операцию SAP.",
): string {
  return error instanceof Error && error.message ? error.message : fallback;
}
