/** True for a Prisma unique-constraint violation (P2002). Duck-typed so it also works through driver adapters and mocks. */
export function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "P2002";
}
