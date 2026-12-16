-- AlterTable
ALTER TABLE "Email" ADD COLUMN "round" INTEGER;
ALTER TABLE "Email" ADD COLUMN "roundName" TEXT;

-- CreateTable
CREATE TABLE "ApplicationTag" (
    "applicationId" TEXT NOT NULL,
    "tagId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY ("applicationId", "tagId"),
    CONSTRAINT "ApplicationTag_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ApplicationTag_tagId_fkey" FOREIGN KEY ("tagId") REFERENCES "Tag" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Application" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "company" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT '',
    "stage" TEXT NOT NULL,
    "stageSource" TEXT NOT NULL DEFAULT 'ai',
    "stageSetAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "round" INTEGER,
    "roundName" TEXT,
    "notes" TEXT,
    "source" TEXT NOT NULL DEFAULT 'email',
    "lastUpdateAt" DATETIME NOT NULL,
    "nextEventAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_Application" ("company", "createdAt", "id", "lastUpdateAt", "nextEventAt", "role", "stage", "updatedAt") SELECT "company", "createdAt", "id", "lastUpdateAt", "nextEventAt", "role", "stage", "updatedAt" FROM "Application";
DROP TABLE "Application";
ALTER TABLE "new_Application" RENAME TO "Application";
CREATE UNIQUE INDEX "Application_company_role_key" ON "Application"("company", "role");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
