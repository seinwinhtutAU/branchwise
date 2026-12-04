/** Keeps only the names explicitly allowed, without changing their saved spelling or order. */
export function limitSuggestions(
  names: readonly string[],
  include?: readonly string[],
): string[] {
  if (!include) return [...names];
  const allowed = new Set(include.map((name) => name.toLowerCase()));
  return names.filter((name) => allowed.has(name.toLowerCase()));
}

/** Places prioritized names first without dropping the rest. */
export function orderSuggestions(
  names: readonly string[],
  prioritize?: readonly string[],
): string[] {
  if (!prioritize || prioritize.length === 0) return [...names];
  const prioSet = new Set(prioritize.map((name) => name.toLowerCase()));
  return [
    ...names.filter((name) => prioSet.has(name.toLowerCase())),
    ...names.filter((name) => !prioSet.has(name.toLowerCase())),
  ];
}
