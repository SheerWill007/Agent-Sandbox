export const SCOPES = ["exec", "admin", "metrics"] as const;

export type Scope = (typeof SCOPES)[number];

/** True when `value` is a non-empty list containing only known scopes. */
export function isScopeList(value: unknown): value is Scope[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((s) => (SCOPES as readonly unknown[]).includes(s))
  );
}
