import type { Prisma } from "../generated/prisma/client.js";
import { dateProp, objectSchema, uuidProp } from "../common/openapi.js";
export const imageSchema = objectSchema({
  id: uuidProp,
  width: { type: "integer" },
  height: { type: "integer" },
  size: { type: "integer" },
  mime: { type: "string", enum: ["image/webp"] },
  primary: { type: "boolean" },
  status: { type: "string", enum: ["READY", "SAVED"] },
  createdAt: dateProp,
});
export const imagesSchema = { type: "array", items: imageSchema, maxItems: 5 } as const;
export const imageList = {
  select: {
    id: true,
    width: true,
    height: true,
    size: true,
    mime: true,
    primary: true,
    status: true,
    createdAt: true,
  },
  orderBy: [{ primary: "desc" }, { createdAt: "asc" }, { id: "asc" }],
} satisfies Prisma.MediaFindManyArgs;
