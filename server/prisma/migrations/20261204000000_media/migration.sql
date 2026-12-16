-- CreateTable
CREATE TABLE "Media" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "plantId" UUID,
    "productId" UUID,
    "key" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "primary" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'READY',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Media_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MediaBudget" (
    "id" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "writes" INTEGER NOT NULL,

    CONSTRAINT "MediaBudget_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Media_key_key" ON "Media"("key");

-- CreateIndex
CREATE INDEX "Media_ownerId_idx" ON "Media"("ownerId");

-- CreateIndex
CREATE INDEX "Media_plantId_idx" ON "Media"("plantId");

-- CreateIndex
CREATE INDEX "Media_productId_idx" ON "Media"("productId");

-- AddForeignKey
ALTER TABLE "Media" ADD CONSTRAINT "Media_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Media" ADD CONSTRAINT "Media_plantId_fkey" FOREIGN KEY ("plantId") REFERENCES "Plant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Media" ADD CONSTRAINT "Media_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;


ALTER TABLE "Media" ADD CHECK (num_nonnulls("plantId","productId") <= 1);
CREATE UNIQUE INDEX one_primary ON "Media" ("productId") WHERE "primary";
ALTER TABLE "Media" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Media" FORCE ROW LEVEL SECURITY;
CREATE POLICY media_private ON "Media" USING (
  app_rls_off() OR ("productId" IS NULL AND "ownerId" = app_user_id() AND
    ("plantId" IS NULL OR EXISTS (SELECT FROM "Plant" WHERE id="plantId" AND "userId"=app_user_id() AND "deletedAt" IS NULL)))
);
CREATE POLICY media_shop ON "Media" FOR SELECT USING (
  EXISTS (SELECT FROM "Product" WHERE id="productId" AND "isActive")
);
INSERT INTO "MediaBudget" VALUES ('store',0,0);
ALTER TABLE "MediaBudget" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "MediaBudget" FORCE ROW LEVEL SECURITY;
CREATE POLICY budget_read ON "MediaBudget" FOR SELECT USING (true);
CREATE POLICY budget_charge ON "MediaBudget" FOR UPDATE USING (app_rls_off() OR app_user_id() IS NOT NULL);
GRANT SELECT,INSERT,UPDATE,DELETE ON "Media" TO leaf_root_runtime;
GRANT SELECT,UPDATE ON "MediaBudget" TO leaf_root_runtime;
