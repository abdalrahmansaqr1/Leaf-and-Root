import { ServiceUnavailableException, UnprocessableEntityException } from "@nestjs/common";
import { get, put } from "@vercel/blob";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";

export const limit = 3 * 1024 * 1024;
export type Upload = { originalname: string; mimetype: string; buffer: Buffer };

export async function normalize(file?: Upload) {
  try {
    if (!file || /[\\/:\x00-\x1f]|\.\./.test(file.originalname) || file.buffer.length > limit)
      throw Error();
    const b = file.buffer;
    const isRaster =
      b.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex")) ||
      b.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) ||
      (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP");
    if (!isRaster) throw Error();
    const image = sharp(file.buffer, { limitInputPixels: 16000000, failOn: "warning" });
    const { format, width, height, pages } = await image.metadata();
    if (
      !["jpeg", "png", "webp"].includes(format) ||
      file.mimetype !== "image/" + format ||
      width > 6000 ||
      height > 6000 ||
      (pages ?? 1) > 1
    )
      throw Error();
    const { data, info } = await image
      .rotate()
      .resize(1800, 1800, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer({ resolveWithObject: true });
    if (data.length > limit) throw Error();
    return { data, width: info.width, height: info.height };
  } catch {
    throw new UnprocessableEntityException(
      "Choose a static JPEG, PNG or WebP up to 3 MiB, 6000 per side and 16 MP.",
    );
  }
}

export function storage() {
  const root = process.env.MEDIA_DIR || join(homedir(), ".leaf-media");
  if (process.env.MEDIA_DRIVER === "blob") {
    if (!process.env.BLOB_READ_WRITE_TOKEN) throw new ServiceUnavailableException();
    return {
      async write(key: string, data: Buffer) {
        await put(key, data, {
          access: "private",
          contentType: "image/webp",
          addRandomSuffix: false,
        });
      },
      async read(key: string) {
        const result = await get(key, { access: "private", useCache: false });
        if (!result?.stream) throw Error();
        return Buffer.from(await new Response(result.stream).arrayBuffer());
      },
    };
  }
  if (
    process.env.VERCEL ||
    process.env.NODE_ENV === "production" ||
    (process.env.MEDIA_DRIVER && process.env.MEDIA_DRIVER !== "local")
  )
    throw new ServiceUnavailableException();
  return {
    async write(key: string, data: Buffer) {
      await mkdir(root, { recursive: true, mode: 0o700 });
      await writeFile(join(root, key), data, { flag: "wx", mode: 0o600 });
    },
    read: (key: string) => readFile(join(root, key)),
  };
}
