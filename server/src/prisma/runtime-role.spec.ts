import { describe, expect, it, vi } from "vitest";
import { checkRuntimeRole, type RoleFacts, unsafeRoleReasons } from "./runtime-role.js";

const safe: RoleFacts = { role: "leaf_root_app", rolsuper: false, rolbypassrls: false, inheritsBypass: false, ownsTables: false };
const prismaReturning = (facts: RoleFacts) => ({ $queryRaw: vi.fn().mockResolvedValue([facts]) }) as never;

describe("runtime database role check", () => {
  it("accepts a least-privilege runtime role", () => {
    expect(unsafeRoleReasons(safe)).toEqual([]);
  });

  it.each([
    ["rolsuper", /superuser/],
    ["rolbypassrls", /BYPASSRLS/],
    ["inheritsBypass", /member of a superuser or BYPASSRLS role/],
    ["ownsTables", /owns application tables/],
  ] as const)("flags %s", (field, reason) => {
    const reasons = unsafeRoleReasons({ ...safe, [field]: true });
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toMatch(reason);
  });

  it("refuses to start in production with an unsafe role, naming the role but no URL", async () => {
    const warn = vi.fn();
    await expect(checkRuntimeRole(prismaReturning({ ...safe, role: "neondb_owner", ownsTables: true }), true, warn)).rejects.toThrow(
      /"neondb_owner" owns application tables.*leaf_root_runtime/,
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it("only warns outside production", async () => {
    const warn = vi.fn();
    await checkRuntimeRole(prismaReturning({ ...safe, rolsuper: true, rolbypassrls: true }), false, warn);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/is a superuser, has BYPASSRLS/));
  });

  it("is silent for a safe role in production", async () => {
    const warn = vi.fn();
    await expect(checkRuntimeRole(prismaReturning(safe), true, warn)).resolves.toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });
});
