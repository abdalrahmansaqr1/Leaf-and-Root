import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import {
  apiClient,
  registerAdmin,
  registerUser,
  startTestApp,
  type TestApp,
} from "../test/http.js";

let t: TestApp, dir: string;
const png = await sharp({ create: { width: 20, height: 12, channels: 3, background: "green" } })
  .png()
  .toBuffer();
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "leaf-"));
  vi.stubEnv("MEDIA_DIR", dir);
  vi.stubEnv("MEDIA_DRIVER", "local");
  t = await startTestApp();
});
afterAll(async () => {
  await t.close();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});
function send(
  path: string,
  cookie = "",
  bytes: Buffer = png,
  headers: Record<string, string> = {},
) {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(bytes)], { type: "image/png" }), "leaf.png");
  return fetch(t.baseUrl + "/api/v1/media/" + path, {
    method: "POST",
    headers: { cookie, ...headers },
    body: form,
  });
}
async function data(r: Response) {
  return ((await r.json()) as any).data;
}
it("isolates owners in HTTP and RLS, preserves verified bytes across restart and restore", async () => {
  const a = await registerUser(t.baseUrl),
    b = await registerUser(t.baseUrl);
  let api = apiClient(t);
  const plant = (await data(await api("/plants", { as: a, body: { name: "Mint" } }))).plant;
  const path = "plants/" + plant.id;
  expect((await send(path)).status).toBe(401);
  expect((await send(path, b.cookie)).status).toBe(404);
  expect(
    (
      await send(path, a.cookie, png, {
        "sec-fetch-site": "cross-site",
        origin: "https://other.example",
      })
    ).status,
  ).toBe(403);
  expect((await send(path, a.cookie, Buffer.from("fake"))).status).toBe(422);
  expect((await send(path, a.cookie, Buffer.alloc(3145730))).status).toBe(413);
  const res = await send(path, "", png, { authorization: "Bearer " + a.cookie.split("=")[1] });
  expect(res.status).toBe(201);
  const { image } = await data(res);
  expect(image).not.toHaveProperty("key");
  const url = "/media/" + path + "/" + image.id;
  expect((await api(url, { as: b })).status).toBe(404);
  expect((await api("/media/shop/" + image.id)).status).toBe(404);
  const seen = await t.prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.rls','on',true),set_config('app.user_id',${b.id},true)`;
    return tx.media.count({ where: { id: image.id } });
  });
  expect(seen).toBe(0);
  const first = await api(url, { as: a });
  expect(first.headers.get("content-type")).toContain("image/webp");
  const bytes = Buffer.from(await first.arrayBuffer());
  expect((await sharp(bytes).metadata()).width).toBe(20);
  await t.close();
  t = await startTestApp();
  api = apiClient(t);
  expect(Buffer.from(await (await api(url, { as: a })).arrayBuffer())).toEqual(bytes);
  await api("/" + path, { as: a, method: "DELETE" });
  expect((await api(url, { as: a })).status).toBe(404);
  await api("/" + path + "/restore", { as: a, method: "POST" });
  expect((await api(url, { as: a })).status).toBe(200);
  const replace = path + "?replace=" + image.id;
  vi.stubEnv("MEDIA_DRIVER", "disabled");
  expect((await send(replace, a.cookie)).status).toBe(503);
  vi.stubEnv("MEDIA_DRIVER", "local");
  expect((await api(url, { as: a })).status).toBe(200);
  expect((await send(replace, a.cookie)).status).toBe(201);
  expect((await send(replace, a.cookie)).status).toBe(404);
  expect((await api(url, { as: a })).status).toBe(404);
});
it("only admins change products and inactive content disappears", async () => {
  const admin = await registerAdmin(t),
    u = await registerUser(t.baseUrl);
  const api = apiClient(t);
  const product = await t.prisma.product.create({ data: { name: "Leaf", priceCents: 200 } });
  const path = "products/" + product.id;
  expect((await send(path, u.cookie)).status).toBe(403);
  const one = (await data(await send(path, admin.cookie))).image;
  expect(one.primary).toBe(true);
  const two = (await data(await send(path, admin.cookie))).image;
  expect(
    (await api("/media/" + path + "/" + two.id + "/primary", { as: admin, method: "PATCH" }))
      .status,
  ).toBe(200);
  expect((await data(await api("/" + path))).product.images[0].id).toBe(two.id);
  expect((await api("/media/shop/" + two.id)).status).toBe(200);
  await t.prisma.product.update({ where: { id: product.id }, data: { isActive: false } });
  expect((await api("/media/shop/" + two.id)).status).toBe(404);
  expect((await api("/media/" + path + "/" + two.id, { as: admin, method: "DELETE" })).status).toBe(
    200,
  );
  expect((await data(await api("/media/" + path, { as: admin }))).images[0].primary).toBe(true);
});
it("persists private submissions and enforces the gallery cap", async () => {
  const a = await registerUser(t.baseUrl),
    b = await registerUser(t.baseUrl);
  const retry = "submissions/me?requestId=" + crypto.randomUUID();
  const first = await data(await send(retry, a.cookie));
  expect(await data(await send(retry, a.cookie))).toEqual(first);
  for (let i = 0; i < 4; i++) expect((await send("submissions/me", a.cookie)).status).toBe(201);
  expect((await send("submissions/me", a.cookie)).status).toBe(409);
  const api = apiClient(t);
  const photos = (await data(await api("/media/submissions/me", { as: a }))).images;
  expect(photos[0].status).toBe("SAVED");
  expect((await api("/media/submissions/me/" + photos[0].id, { as: b })).status).toBe(404);
});
it("rejects expired sessions and throttles uploads", async () => {
  const { resetEnvCache } = await import("../config/env.js");
  await t.close();
  vi.stubEnv("WRITE_RATE_LIMIT_PER_MINUTE", "1");
  resetEnvCache();
  t = await startTestApp();
  const a = await registerUser(t.baseUrl);
  expect((await send("submissions/me", a.cookie)).status).toBe(201);
  expect((await send("submissions/me", a.cookie)).status).toBe(429);
  const b = await registerUser(t.baseUrl);
  await t.prisma.session.updateMany({ where: { userId: b.id }, data: { expiresAt: new Date(0) } });
  expect((await send("submissions/me", b.cookie)).status).toBe(401);
  resetEnvCache();
});
