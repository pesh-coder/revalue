import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "media" ALTER COLUMN "public_approved" SET DEFAULT true;
  ALTER TABLE "files" ALTER COLUMN "public_approved" SET DEFAULT true;`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "media" ALTER COLUMN "public_approved" SET DEFAULT false;
  ALTER TABLE "files" ALTER COLUMN "public_approved" SET DEFAULT false;`)
}
