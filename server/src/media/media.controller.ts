import {
  Controller,
  Get,
  Post,
  Delete,
  Patch,
  Param,
  Query,
  UseGuards,
  Injectable,
  ExecutionContext,
  UseInterceptors,
  UploadedFile,
  StreamableFile,
  Header,
  NotFoundException,
  ConflictException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import {
  ApiBearerAuth,
  ApiCookieAuth,
  ApiConsumes,
  ApiBody,
  ApiTags,
  ApiProduces,
  ApiQuery,
  ApiParam,
  ApiOkResponse,
  ApiCreatedResponse,
  ApiOperation,
} from "@nestjs/swagger";
import { createHash, randomUUID } from "node:crypto";
import { AdminGuard } from "../auth/admin.guard.js";
import { CurrentUser, SessionAuthGuard } from "../auth/session-auth.guard.js";
import { ContentWrite } from "../auth/auth-rate-limit.js";
import { requireUuid } from "../common/query.js";
import { PrismaService } from "../prisma/prisma.service.js";
import type { Prisma } from "../generated/prisma/client.js";
import { limit, normalize, storage, type Upload } from "./storage.js";

import { imageList, imageSchema, imagesSchema } from "./metadata.js";
import { envelopeOf } from "../common/openapi.js";

@Injectable()
export class MediaGuard {
  constructor(private admin: AdminGuard) {}
  canActivate(ctx: ExecutionContext) {
    return ctx.switchToHttp().getRequest().params.kind === "products"
      ? this.admin.canActivate(ctx)
      : true;
  }
}

const uuid = (id: string) => requireUuid(id, "Image not found");
async function content(row: { key: string } | null) {
  if (!row) throw new NotFoundException();
  try {
    return new StreamableFile(await storage().read(row.key), { type: "image/webp" });
  } catch {
    throw new ServiceUnavailableException();
  }
}

@ApiTags("media")
@Controller("media")
export class ShopImages {
  constructor(private db: PrismaService) {}
  @Get("shop/:id")
  @ApiParam({ name: "id", format: "uuid" })
  @ApiProduces("image/webp")
  @Header("Cache-Control", "private, no-store")
  async show(@Param("id") id: string) {
    return content(
      await this.db.media.findFirst({ where: { id: uuid(id), product: { isActive: true } } }),
    );
  }
}

type Params = { kind: string; resource: string; id: string };
@ApiTags("media")
@ApiCookieAuth("leaf_root_session")
@ApiBearerAuth()
@UseGuards(SessionAuthGuard, MediaGuard)
@ApiParam({ name: "kind", enum: ["plants", "products", "submissions"] })
@ApiParam({
  name: "resource",
  description: "Owned active plant UUID, product UUID (ADMIN), or me for submissions",
})
@Controller("media/:kind/:resource")
export class MediaController {
  constructor(private db: PrismaService) {}
  private async scope(tx: Prisma.TransactionClient, p: Params, ownerId: string) {
    if (p.kind === "submissions" && p.resource === "me")
      return { ownerId, plantId: null, productId: null };
    const id = uuid(p.resource);
    if (p.kind === "products" && (await tx.product.findUnique({ where: { id } })))
      return { productId: id };
    if (
      p.kind === "plants" &&
      (await tx.plant.findFirst({ where: { id, userId: ownerId, deletedAt: null } }))
    )
      return { plantId: id, ownerId };
    throw new NotFoundException();
  }
  @Get()
  @ApiOkResponse({ schema: envelopeOf("images", imagesSchema) })
  async list(@Param() p: Params, @CurrentUser() user: { id: string }) {
    const where = await this.scope(this.db, p, user.id);
    return { data: { images: await this.db.media.findMany({ where, ...imageList }) } };
  }
  @Get(":id")
  @ApiParam({ name: "id", format: "uuid" })
  @ApiProduces("image/webp")
  @Header("Cache-Control", "private, no-store")
  async show(@Param() p: Params, @CurrentUser() user: { id: string }) {
    const where = await this.scope(this.db, p, user.id);
    return content(await this.db.media.findFirst({ where: { ...where, id: uuid(p.id) } }));
  }

  // Serialize gallery changes, including the first insert into an empty gallery.
  private change<T>(
    p: Params,
    owner: string,
    fn: (tx: Prisma.TransactionClient, where: Prisma.MediaWhereInput) => Promise<T>,
  ) {
    return this.db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "MediaBudget" WHERE id='store' FOR UPDATE`;
        return fn(tx, await this.scope(tx, p, owner));
      },
      { timeout: 20000 },
    );
  }

  @Post()
  @ContentWrite()
  @ApiOperation({
    summary: "Upload and attach one static JPEG, PNG or WebP (3 MiB, 16 MP, 6000 px per side).",
  })
  @ApiCreatedResponse({ schema: envelopeOf("image", imageSchema) })
  @ApiConsumes("multipart/form-data")
  @ApiQuery({
    name: "requestId",
    required: false,
    type: String,
    description: "Fresh UUID per upload. Reuse for a retry.",
  })
  @ApiQuery({ name: "replace", required: false, type: String })
  @ApiBody({
    schema: {
      type: "object",
      required: ["file"],
      properties: { file: { type: "string", format: "binary" } },
    },
  })
  @UseInterceptors(
    FileInterceptor("file", {
      preservePath: true,
      limits: { fileSize: limit + 1, files: 1, fields: 0, parts: 2 },
    }),
  )
  async add(
    @Param() p: Params,
    @CurrentUser() user: { id: string },
    @UploadedFile() file: Upload,
    @Query("replace") replace?: string,
    @Query("requestId") requestId?: string,
  ) {
    await this.scope(this.db, p, user.id);
    const { data, width, height } = await normalize(file);
    return this.change(p, user.id, async (tx, where) => {
      const rows = await tx.media.findMany({ where, ...imageList });
      // Scope a retry to one actor, gallery and replacement. Never attach a client-selected media id.
      let id: string | undefined;
      if (requestId !== undefined) {
        const hash = createHash("sha256")
          .update(JSON.stringify([user.id, p.kind, p.resource, replace, uuid(requestId)]))
          .digest("hex");
        id = [
          hash.slice(0, 8),
          hash.slice(8, 12),
          "4" + hash.slice(13, 16),
          "8" + hash.slice(17, 20),
          hash.slice(20, 32),
        ].join("-");
        const previous = rows.find((r) => r.id === id);
        if (previous) {
          const saved = await tx.media.findUniqueOrThrow({ where: { id } });
          let bytes: Buffer;
          try {
            bytes = await storage().read(saved.key);
          } catch {
            throw new ServiceUnavailableException();
          }
          if (!data.equals(bytes)) throw new ConflictException("Request ID already used");
          return { data: { image: previous } };
        }
      }
      const old = replace === undefined ? undefined : rows.find((r) => r.id === uuid(replace));
      if (replace !== undefined && !old) throw new NotFoundException();
      if (!old && rows.length >= 5)
        throw new ConflictException("Five photos maximum. Remove one first.");
      const charge = await tx.mediaBudget.updateMany({
        where: { id: "store", bytes: { lte: 800000000 - data.length }, writes: { lt: 1500 } },
        data: { bytes: { increment: data.length }, writes: { increment: 1 } },
      });
      if (!charge.count) throw new ConflictException("Storage budget reached");
      const key = randomUUID() + ".webp";
      try {
        const store = storage();
        await store.write(key, data);
        if (!(await store.read(key)).equals(data)) throw Error();
      } catch {
        throw new ServiceUnavailableException();
      }
      const product = p.kind === "products";
      const values = {
        id,
        ownerId: user.id,
        key,
        width,
        height,
        size: data.length,
        mime: "image/webp",
        productId: product ? p.resource : null,
        plantId: p.kind === "plants" ? p.resource : null,
        primary: product && (old?.primary ?? !rows.length),
        status: p.kind === "submissions" ? "SAVED" : "READY",
      };
      if (old) await tx.media.delete({ where: { id: old.id } });
      const image = await tx.media.create({ data: values, select: imageList.select });
      return { data: { image } };
    });
  }
  @ApiParam({ name: "id", format: "uuid" })
  @Delete(":id")
  @ContentWrite()
  remove(@Param() p: Params, @CurrentUser() user: { id: string }) {
    return this.change(p, user.id, async (tx, where) => {
      const rows = await tx.media.findMany({ where, ...imageList });
      const row = rows.find((r) => r.id === uuid(p.id));
      if (!row) throw new NotFoundException();
      await tx.media.delete({ where: { id: row.id } });
      if (row.primary && rows[1])
        await tx.media.update({ where: { id: rows[1].id }, data: { primary: true } });
      return { data: { removed: true } };
    });
  }
  @ApiParam({ name: "id", format: "uuid" })
  @Patch(":id/primary")
  @ContentWrite()
  primary(@Param() p: Params, @CurrentUser() user: { id: string }) {
    if (p.kind !== "products") throw new NotFoundException();
    return this.change(p, user.id, async (tx, where) => {
      await tx.media.updateMany({ where, data: { primary: false } });
      const result = await tx.media.updateMany({
        where: { ...where, id: uuid(p.id) },
        data: { primary: true },
      });
      if (!result.count) throw new NotFoundException();
      return { data: { primary: p.id } };
    });
  }
}
