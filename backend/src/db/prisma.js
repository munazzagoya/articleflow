import "dotenv/config";
import { PrismaClient } from "../generated/prisma-stage5/index.js";

export const prisma = new PrismaClient();

export async function checkDatabaseHealth() {
  await prisma.$queryRaw`SELECT 1`;
}

export async function disconnectDatabase() {
  await prisma.$disconnect();
}
