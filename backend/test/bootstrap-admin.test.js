import assert from "node:assert/strict";
import test from "node:test";
import { bootstrapInitialAdministrator } from "../scripts/bootstrap-admin.js";

test("first-administrator bootstrap creates ADMIN atomically with serializable isolation", async () => {
  let transactionOptions;
  let createdUser;
  const client = {
    async $transaction(operation, options) {
      transactionOptions = options;
      return operation({
        user: {
          count: async ({ where }) => {
            assert.deepEqual(where, { role: "ADMIN" });
            return 0;
          },
          create: async ({ data }) => {
            createdUser = data;
            return { id: "admin-id", email: data.email, role: data.role };
          },
        },
      });
    },
  };

  const result = await bootstrapInitialAdministrator({
    email: " Admin@Example.org ",
    password: "secure-admin-password",
    client,
  });

  assert.deepEqual(transactionOptions, { isolationLevel: "Serializable" });
  assert.deepEqual(result, {
    id: "admin-id",
    email: "admin@example.org",
    role: "ADMIN",
  });
  assert.equal(createdUser.role, "ADMIN");
  assert.match(createdUser.passwordHash, /^\$2[aby]\$12\$/);
  assert.notEqual(createdUser.passwordHash, "secure-admin-password");
});

test("first-administrator bootstrap refuses an existing administrator without creating a user", async () => {
  let createCalled = false;
  const client = {
    async $transaction(operation) {
      return operation({
        user: {
          count: async () => 1,
          create: async () => {
            createCalled = true;
          },
        },
      });
    },
  };

  await assert.rejects(
    bootstrapInitialAdministrator({
      email: "admin@example.org",
      password: "secure-admin-password",
      client,
    }),
    /An administrator already exists/,
  );
  assert.equal(createCalled, false);
});
