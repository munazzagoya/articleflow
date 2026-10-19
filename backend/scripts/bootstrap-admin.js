import "dotenv/config";
import { pathToFileURL } from "node:url";
import { prisma } from "../src/db/prisma.js";
import { createUser, normalizeEmail, validatePassword } from "../src/services/authService.js";

export async function bootstrapInitialAdministrator({
  email: rawEmail,
  password,
  client = prisma,
}) {
  const email = normalizeEmail(rawEmail);
  if (!email || !validatePassword(password)) {
    throw new Error("A valid email and a 12-72 byte password are required.");
  }

  return client.$transaction(async (transaction) => {
    const adminCount = await transaction.user.count({ where: { role: "ADMIN" } });
    if (adminCount > 0) {
      throw new Error("An administrator already exists; first-admin bootstrap is no longer available.");
    }

    return createUser({ email, password, role: "ADMIN" }, transaction);
  }, { isolationLevel: "Serializable" });
}

async function main() {
  await bootstrapInitialAdministrator({
    email: process.env.BOOTSTRAP_ADMIN_EMAIL,
    password: process.env.BOOTSTRAP_ADMIN_PASSWORD,
  });
  console.log("Initial administrator account created. Remove the bootstrap environment values now.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
    .catch((error) => {
      console.error("Administrator bootstrap failed:", error.message);
      process.exitCode = 1;
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
