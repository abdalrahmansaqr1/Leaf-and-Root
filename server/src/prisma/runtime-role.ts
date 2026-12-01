import type { PrismaService } from "./prisma.service.js";

export type RoleFacts = {
  role: string;
  rolsuper: boolean;
  rolbypassrls: boolean;
  /** Member of another role that is a superuser or has BYPASSRLS (e.g. Neon's neon_superuser). */
  inheritsBypass: boolean;
  /** Owns tables in the current schema, i.e. the migration/owner role (DDL can disable RLS). */
  ownsTables: boolean;
};

/** Each reason means PostgreSQL would silently skip, or let the API switch off, row-level security. */
export function unsafeRoleReasons(facts: RoleFacts): string[] {
  const reasons: string[] = [];
  if (facts.rolsuper) reasons.push("is a superuser");
  if (facts.rolbypassrls) reasons.push("has BYPASSRLS");
  if (facts.inheritsBypass) reasons.push("is a member of a superuser or BYPASSRLS role");
  if (facts.ownsTables) reasons.push("owns application tables (use the owner only for migrations)");
  return reasons;
}

export async function readRoleFacts(prisma: Pick<PrismaService, "$queryRaw">): Promise<RoleFacts> {
  const [facts] = await prisma.$queryRaw<RoleFacts[]>`
    SELECT current_user::text AS "role", r.rolsuper, r.rolbypassrls,
      EXISTS (
        SELECT 1 FROM pg_roles b
        WHERE b.oid <> r.oid AND (b.rolsuper OR b.rolbypassrls) AND pg_has_role(r.oid, b.oid, 'MEMBER')
      ) AS "inheritsBypass",
      EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = current_schema() AND tableowner = current_user) AS "ownsTables"
    FROM pg_roles r WHERE r.rolname = current_user`;
  if (!facts) throw new Error("Could not read the database role's attributes");
  return facts;
}

/**
 * The API must connect as a least-privilege member of leaf_root_runtime (DEPLOYMENT.md §7). Production
 * refuses to start otherwise; elsewhere it only warns, since local Docker defaults to a superuser.
 */
export async function checkRuntimeRole(
  prisma: Pick<PrismaService, "$queryRaw">,
  production: boolean,
  warn: (message: string) => void,
): Promise<void> {
  const facts = await readRoleFacts(prisma);
  const reasons = unsafeRoleReasons(facts);
  if (reasons.length === 0) return;
  const message =
    `Database role "${facts.role}" ${reasons.join(", ")}: row-level security would not protect user data. ` +
    "Connect DATABASE_URL as a member of leaf_root_runtime (see DEPLOYMENT.md, database roles).";
  if (production) throw new Error(message);
  warn(message);
}
