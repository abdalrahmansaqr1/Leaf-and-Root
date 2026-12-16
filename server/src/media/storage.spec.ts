import { afterEach, expect, it, vi } from "vitest";
import { get, put } from "@vercel/blob";
import sharp from "sharp";
import { normalize, storage } from "./storage.js";
vi.mock("@vercel/blob", () => ({ get: vi.fn(), put: vi.fn() }));
afterEach(() => vi.unstubAllEnvs());
it.each(["jpeg", "webp", "png"] as const)(
  "decodes %s, strips EXIF and rejects spoofing",
  async (format) => {
    const buffer = await sharp({ create: { width: 8, height: 8, channels: 3, background: "red" } })
      .withMetadata()
      .toFormat(format)
      .toBuffer();
    const file = { buffer, mimetype: "image/" + format, originalname: "image" };
    expect((await sharp((await normalize(file)).data).metadata()).exif).toBeUndefined();
    await expect(normalize({ ...file, mimetype: "image/svg+xml" })).rejects.toThrow();
    await expect(normalize({ ...file, originalname: "../image" })).rejects.toThrow();
    await expect(normalize({ ...file, buffer: buffer.subarray(0, 10) })).rejects.toThrow();
  },
);
it("rejects SVG and large dimensions", async () => {
  for (const buffer of [
    Buffer.from("<svg/>"),
    await sharp({ create: { width: 6001, height: 1, channels: 3, background: "red" } })
      .png()
      .toBuffer(),
  ]) {
    await expect(
      normalize({ buffer, mimetype: "image/png", originalname: "test" }),
    ).rejects.toThrow();
  }
});
it("fails closed in production and uses private Blob with no cached verification", async () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("MEDIA_DRIVER", "local");
  expect(storage).toThrow();
  vi.stubEnv("MEDIA_DRIVER", "blob");
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", "mock");
  const bytes = Buffer.from("sample");
  await storage().write("sample.webp", bytes);
  expect(put).toHaveBeenCalledWith(
    "sample.webp",
    bytes,
    expect.objectContaining({ access: "private", addRandomSuffix: false }),
  );
  vi.mocked(get).mockResolvedValueOnce({ stream: new Response("sample").body } as any);
  expect(await storage().read("sample.webp")).toEqual(bytes);
  expect(get).toHaveBeenCalledWith("sample.webp", { access: "private", useCache: false });
  vi.mocked(get).mockResolvedValueOnce(null);
  await expect(storage().read("missing.webp")).rejects.toThrow();
});
