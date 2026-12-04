-- AlterTable
ALTER TABLE "JvCalculationSnapshot" ADD COLUMN     "priceCatalogVersionId" TEXT;

-- CreateTable
CREATE TABLE "JvPriceCatalog" (
    "profile" TEXT NOT NULL,
    "activeVersionId" TEXT,

    CONSTRAINT "JvPriceCatalog_pkey" PRIMARY KEY ("profile")
);

-- CreateTable
CREATE TABLE "JvPriceVersion" (
    "id" TEXT NOT NULL,
    "profile" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "formatVersion" TEXT NOT NULL DEFAULT 'JV-LINE-CATALOG-1',
    "state" TEXT NOT NULL DEFAULT 'DRAFT',
    "previousVersionId" TEXT,
    "entries" JSONB NOT NULL,
    "baseProvider" TEXT NOT NULL,
    "contentSha256" TEXT NOT NULL,
    "comment" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "approverId" TEXT,
    "approvedAt" TIMESTAMP(3),

    CONSTRAINT "JvPriceVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JvPriceEvent" (
    "id" BIGSERIAL NOT NULL,
    "versionId" TEXT,
    "profile" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "sku" TEXT,
    "previousValue" TEXT,
    "value" TEXT,
    "reason" TEXT NOT NULL,
    "sourceSha256" TEXT,
    "actorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JvPriceEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "JvPriceVersion_profile_id_key" ON "JvPriceVersion"("profile", "id");

-- CreateIndex
CREATE UNIQUE INDEX "JvPriceVersion_profile_number_key" ON "JvPriceVersion"("profile", "number");

-- CreateIndex
CREATE INDEX "JvPriceEvent_profile_sku_id_idx" ON "JvPriceEvent"("profile", "sku", "id");

-- CreateIndex
CREATE INDEX "JvPriceEvent_versionId_id_idx" ON "JvPriceEvent"("versionId", "id");

-- AddForeignKey
ALTER TABLE "JvCalculationSnapshot" ADD CONSTRAINT "JvCalculationSnapshot_priceCatalogVersionId_fkey" FOREIGN KEY ("priceCatalogVersionId") REFERENCES "JvPriceVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JvPriceCatalog" ADD CONSTRAINT "JvPriceCatalog_profile_activeVersionId_fkey" FOREIGN KEY ("profile", "activeVersionId") REFERENCES "JvPriceVersion"("profile", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JvPriceVersion" ADD CONSTRAINT "JvPriceVersion_profile_previousVersionId_fkey" FOREIGN KEY ("profile", "previousVersionId") REFERENCES "JvPriceVersion"("profile", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JvPriceVersion" ADD CONSTRAINT "JvPriceVersion_profile_fkey" FOREIGN KEY ("profile") REFERENCES "JvPriceCatalog"("profile") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JvPriceEvent" ADD CONSTRAINT "JvPriceEvent_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "JvPriceVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "JvPriceCatalog" ADD CONSTRAINT "JvPriceCatalog_profile_values"
  CHECK (profile IN ('COMPLETATION', 'RETAIL'));
ALTER TABLE "JvPriceVersion" ADD CONSTRAINT "JvPriceVersion_state_values"
  CHECK (state IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED')
    AND ((state = 'APPROVED') = ("approvedAt" IS NOT NULL AND "approverId" IS NOT NULL)));
ALTER TABLE "JvPriceVersion" ADD CONSTRAINT "JvPriceVersion_shape"
  CHECK (number > 1 AND revision >= 1 AND jsonb_typeof(entries) = 'object'
    AND "contentSha256" ~ '^[0-9a-f]{64}$');

INSERT INTO "JvPriceCatalog" (profile) VALUES ('COMPLETATION'), ('RETAIL');

CREATE FUNCTION jv_price_preserve_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.state = 'APPROVED' THEN
    RAISE EXCEPTION 'Immutable JV price version' USING ERRCODE = '23514';
  END IF;
  IF OLD.state = 'PENDING_APPROVAL' AND (NEW.entries IS DISTINCT FROM OLD.entries
     OR NEW."contentSha256" IS DISTINCT FROM OLD."contentSha256") THEN
    RAISE EXCEPTION 'Submitted JV prices must be returned to draft before editing' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "JvPriceVersion_immutable"
  BEFORE UPDATE OR DELETE ON "JvPriceVersion" FOR EACH ROW EXECUTE FUNCTION jv_price_preserve_history();

CREATE FUNCTION jv_price_require_approved() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."activeVersionId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "JvPriceVersion" WHERE id = NEW."activeVersionId" AND profile = NEW.profile AND state = 'APPROVED'
  ) THEN
    RAISE EXCEPTION 'JV active price version must be approved' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "JvPriceCatalog_approved"
  BEFORE INSERT OR UPDATE ON "JvPriceCatalog" FOR EACH ROW EXECUTE FUNCTION jv_price_require_approved();
