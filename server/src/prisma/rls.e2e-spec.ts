import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { apiClient, registerUser, startTestApp, type TestApp } from "../test/http.js";

type Json = Record<string, any>;

/**
 * Row-level security is a second, database-enforced line behind the services' own ownership filters.
 * These tests talk to PostgreSQL as the API's runtime role (not a superuser) with the same settings
 * the per-request transaction uses, and deliberately "forget" the ownership filter.
 */
describe("row-level security on per-user tables", () => {
  let t: TestApp;
  let alice: Awaited<ReturnType<typeof registerUser>>;
  let bob: Awaited<ReturnType<typeof registerUser>>;
  let bobPlantId: string;

  /** Runs `fn` as the request transaction of `userId` would: app.rls on, app.user_id set locally. */
  const asUser = <T>(userId: string, fn: (tx: any) => Promise<T>) =>
    (t.prisma as any).$transaction(async (tx: any) => {
      await tx.$executeRaw`SELECT set_config('app.rls', 'on', true), set_config('app.user_id', ${userId}, true)`;
      return fn(tx);
    });

  beforeAll(async () => {
    t = await startTestApp();
    const api = apiClient(t);
    alice = await registerUser(t.baseUrl, "Alice RLS");
    bob = await registerUser(t.baseUrl, "Bob RLS");
    const created = await api("/plants", { as: bob, body: { name: "Bob's fern" } });
    expect(created.status).toBe(201);
    bobPlantId = ((await created.json()) as Json).data.plant.id;
  });
  afterAll(() => t.close());

  it("runs the API as a non-superuser that RLS applies to", async () => {
    const [row] = await t.prisma.$queryRaw<{ superuser: boolean; member: boolean }[]>`
      SELECT rolsuper AS superuser, pg_has_role(current_user, 'leaf_root_runtime', 'member') AS member
      FROM pg_roles WHERE rolname = current_user`;
    expect(row).toEqual({ superuser: false, member: true });
  });

  it("hides another user's plants, sessions and care tasks even without an ownership filter", async () => {
    const seen = await asUser(alice.id, async (tx) => ({
      plants: await tx.plant.count({ where: { id: bobPlantId } }),
      sessions: await tx.session.count({ where: { userId: bob.id } }),
      ownSessions: await tx.session.count({ where: { userId: alice.id } }),
      tasks: await tx.careTask.count({ where: { plantId: bobPlantId } }),
    }));
    expect(seen).toEqual({ plants: 0, sessions: 0, ownSessions: 1, tasks: 0 });
    expect(await asUser(bob.id, (tx) => tx.plant.count({ where: { id: bobPlantId } }))).toBe(1);
  });

  it("refuses to write rows owned by someone else", async () => {
    await expect(
      asUser(alice.id, (tx) => tx.plant.create({ data: { name: "Planted on Bob", userId: bob.id } })),
    ).rejects.toThrow(/row-level security|violates/i);
    const updated = await asUser(alice.id, (tx) =>
      tx.plant.updateMany({ where: { id: bobPlantId }, data: { name: "Hijacked" } }),
    );
    expect(updated.count).toBe(0);
    const deleted = await asUser(alice.id, (tx) => tx.session.deleteMany({ where: { userId: bob.id } }));
    expect(deleted.count).toBe(0);
    expect((await t.prisma.plant.findUniqueOrThrow({ where: { id: bobPlantId } })).name).toBe("Bob's fern");
  });

  it("an anonymous request context sees no private rows at all", async () => {
    expect(await asUser("", (tx) => tx.plant.count())).toBe(0);
    expect(await asUser("", (tx) => tx.session.count())).toBe(0);
  });

  it("denies the runtime role DDL, the migration ledger and audit tampering", async () => {
    await expect(t.prisma.$queryRaw`SELECT count(*) FROM "_prisma_migrations"`).rejects.toThrow(/permission denied/);
    await expect(t.prisma.$executeRawUnsafe('ALTER TABLE "Plant" DISABLE ROW LEVEL SECURITY')).rejects.toThrow(
      /must be owner|permission denied/,
    );
    await expect(t.prisma.$executeRawUnsafe('DROP TABLE "AuditLog"')).rejects.toThrow(/must be owner|permission denied/);
  });
});
