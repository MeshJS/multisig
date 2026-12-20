-- Run with psql in a fresh, isolated rehearsal_test database after the
-- task-board migration. The cluster must have anon and authenticated roles.
\set ON_ERROR_STOP on
DO $$
BEGIN
  IF current_database() <> 'rehearsal_test'
     OR to_regclass('"UserProfile"') IS NOT NULL
     OR EXISTS (SELECT FROM "User") OR EXISTS (SELECT FROM "Contact")
     OR EXISTS (SELECT FROM "Wallet") THEN
    RAISE EXCEPTION 'Expected an empty pre-migration rehearsal_test database';
  END IF;
END $$;

INSERT INTO "User" (id, address, "stakeAddress", "discordId") VALUES
  ('u1', 'addr_old', 'stake_old', 'linked'), ('u2', 'addr_second', 'stake_second', '');
INSERT INTO "Wallet" (id, name, "scriptCbor", type, "signersAddresses", "signersDescriptions", "profileImageIpfsUrl")
VALUES ('w1', 'Treasury', 'deadbeef', 'all', ARRAY['addr_old'], ARRAY['Treasurer'], 'existing-image');
INSERT INTO "Contact" (id, "walletId", name, address, "updatedAt")
VALUES ('c1', 'w1', 'Contractor', 'legacy-address', now());

CREATE TEMP VIEW legacy AS
  SELECT to_jsonb(u) AS row FROM "User" u
  UNION ALL SELECT to_jsonb(w) FROM "Wallet" w
  UNION ALL SELECT to_jsonb(c) FROM "Contact" c;
CREATE TEMP TABLE before_migration AS SELECT * FROM legacy;

\ir ../prisma/migrations/20261217090000_user_profiles_and_personal_contacts/migration.sql

BEGIN;
DO $$
BEGIN
  IF EXISTS ((TABLE legacy EXCEPT ALL TABLE before_migration)
             UNION ALL (TABLE before_migration EXCEPT ALL TABLE legacy))
     OR EXISTS (SELECT FROM "UserProfile") OR EXISTS (SELECT FROM "PersonalContact") THEN
    RAISE EXCEPTION 'Existing records changed or private rows were backfilled';
  END IF;
END $$;

INSERT INTO "UserProfile" ("userId", "displayName", "updatedAt") VALUES ('u1', 'Private', now());
INSERT INTO "PersonalContact" (id, "userId", name, address, "updatedAt")
VALUES ('p1', 'u1', 'Private', 'recipient', now());

-- Exercise the restrictive policies even if an API role receives a grant
-- and a permissive policy later. All test privileges roll back together.
GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON "UserProfile", "PersonalContact" TO anon, authenticated;
CREATE POLICY rehearsal_allow ON "UserProfile" FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY rehearsal_allow ON "PersonalContact" FOR ALL USING (true) WITH CHECK (true);
DO $$
DECLARE
  api_role text;
BEGIN
  IF (SELECT visibility FROM "UserProfile" WHERE "userId" = 'u1') IS DISTINCT FROM 'PRIVATE' THEN
    RAISE EXCEPTION 'Unexpected default visibility';
  END IF;
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    EXECUTE format('SET LOCAL ROLE %I', api_role);
    IF EXISTS (SELECT FROM "UserProfile") OR EXISTS (SELECT FROM "PersonalContact") THEN
      RAISE EXCEPTION 'Private row visible to %', api_role;
    END IF;
    UPDATE "UserProfile" SET bio = 'Changed' WHERE "userId" = 'u1';
    IF FOUND THEN RAISE EXCEPTION 'Profile update succeeded as %', api_role; END IF;
    UPDATE "PersonalContact" SET name = 'Changed' WHERE id = 'p1';
    IF FOUND THEN RAISE EXCEPTION 'Contact update succeeded as %', api_role; END IF;
    DELETE FROM "UserProfile" WHERE "userId" = 'u1';
    IF FOUND THEN RAISE EXCEPTION 'Profile deletion succeeded as %', api_role; END IF;
    DELETE FROM "PersonalContact" WHERE id = 'p1';
    IF FOUND THEN RAISE EXCEPTION 'Contact deletion succeeded as %', api_role; END IF;
    BEGIN
      INSERT INTO "UserProfile" ("userId", "updatedAt") VALUES ('u2', now());
      RAISE EXCEPTION 'Profile write succeeded as %', api_role;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
      INSERT INTO "PersonalContact" (id, "userId", name, address, "updatedAt")
      VALUES ('p2', 'u2', 'Other', 'another', now());
      RAISE EXCEPTION 'Contact write succeeded as %', api_role;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    RESET ROLE;
  END LOOP;
END $$;
ROLLBACK;
\echo Legacy records, private defaults and API role restrictions verified.
