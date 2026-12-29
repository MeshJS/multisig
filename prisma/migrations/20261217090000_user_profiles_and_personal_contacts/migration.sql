BEGIN;

CREATE TYPE "ProfileVisibility" AS ENUM ('PRIVATE', 'ACCEPTED_WALLETS');

CREATE TABLE "UserProfile" (
    "userId" TEXT NOT NULL,
    "displayName" VARCHAR(128),
    "bio" VARCHAR(160),
    "avatarCid" VARCHAR(64),
    "visibility" "ProfileVisibility" NOT NULL DEFAULT 'PRIVATE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserProfile_pkey" PRIMARY KEY ("userId"),
    CONSTRAINT "UserProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "PersonalContact" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" VARCHAR(128) NOT NULL,
    "address" VARCHAR(512) NOT NULL,
    "description" VARCHAR(1000),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PersonalContact_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PersonalContact_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "PersonalContact_userId_name_id_idx" ON "PersonalContact"("userId", "name", "id");
CREATE UNIQUE INDEX "PersonalContact_userId_address_key" ON "PersonalContact"("userId", "address");

-- As with Contact, only the server's Prisma role should access these tables.
ALTER TABLE "UserProfile" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PersonalContact" ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  tbl TEXT;
  api_role TEXT;
BEGIN
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')
  LOOP
    FOREACH tbl IN ARRAY ARRAY['UserProfile', 'PersonalContact']
    LOOP
      EXECUTE format(
        'CREATE POLICY %I ON %I AS RESTRICTIVE FOR ALL TO %I USING (false) WITH CHECK (false)',
        'deny_all_' || api_role || '_' || tbl, tbl, api_role
      );
    END LOOP;
  END LOOP;
END $$;

COMMIT;
