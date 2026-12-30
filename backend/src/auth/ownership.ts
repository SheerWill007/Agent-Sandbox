/**
 * Throws a 403 error when a session is owned by a different API key.
 *
 * Unowned sessions (created with auth disabled or over stdio) and callers
 * without an identity are allowed through. This is enforced where sessions are
 * used (gateway and destroySession), so REST and MCP share one check.
 */
export function assertOwnership(
  session: { ownerId?: string | undefined },
  callerId?: string | undefined,
): void {
  if (session.ownerId && callerId && session.ownerId !== callerId) {
    throw Object.assign(new Error("Session belongs to another owner"), {
      statusCode: 403,
    });
  }
}
