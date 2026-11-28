-- AlterTable
ALTER TABLE "User" ADD COLUMN "employeeCode" TEXT,
ADD COLUMN "designation" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "User_employeeCode_key" ON "User"("employeeCode");
