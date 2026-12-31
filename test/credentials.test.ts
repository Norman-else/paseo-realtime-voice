import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CredentialStore, maskApiKey } from "../server/credentials";

async function withTempDir(fn: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "paseo-rt-creds-"));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("CredentialStore", () => {
  test("maskApiKey masks middle while keeping prefix and last 4 chars", () => {
    assert.equal(maskApiKey("sk-proj-1234567890abcd"), "sk-...abcd");
    assert.equal(maskApiKey("short"), "****");
  });

  test("returns env fallback when no saved file exists", async () => {
    await withTempDir(async (dir) => {
      const store = new CredentialStore(join(dir, "credentials.json"), {
        OPENAI_API_KEY: "sk-proj-1234567890abcd",
      });
      const status = await store.status();
      assert.deepEqual(status, {
        configured: true,
        source: "env",
        hint: "sk-...abcd",
      });
      assert.equal(await store.resolveApiKey(), "sk-proj-1234567890abcd");
    });
  });

  test("returns none when neither file nor env exists", async () => {
    await withTempDir(async (dir) => {
      const store = new CredentialStore(join(dir, "credentials.json"), {});
      assert.deepEqual(await store.status(), {
        configured: false,
        source: "none",
        hint: null,
      });
      assert.equal(await store.resolveApiKey(), null);
    });
  });

  test("save writes atomically with 0600 permissions and overrides env", async () => {
    await withTempDir(async (dir) => {
      const filePath = join(dir, "nested", "credentials.json");
      const store = new CredentialStore(filePath, {
        OPENAI_API_KEY: "sk-env-0000000000env1",
      });
      const status = await store.save("  sk-live-abcdef1234  ");
      assert.deepEqual(status, {
        configured: true,
        source: "saved",
        hint: "sk-...1234",
      });
      assert.equal(await store.resolveApiKey(), "sk-live-abcdef1234");
      const info = await stat(filePath);
      assert.equal(info.mode & 0o777, 0o600);
    });
  });

  test("rejects blank apiKey without clobbering existing key", async () => {
    await withTempDir(async (dir) => {
      const filePath = join(dir, "credentials.json");
      const store = new CredentialStore(filePath, {});
      await store.save("sk-live-keepthis9999");
      await assert.rejects(() => store.save("   "), /empty/i);
      assert.equal(await store.resolveApiKey(), "sk-live-keepthis9999");
    });
  });

  test("corrupt credentials.json falls back cleanly to env or none", async () => {
    await withTempDir(async (dir) => {
      const filePath = join(dir, "credentials.json");
      await writeFile(filePath, "{not-valid-json", "utf8");
      const withEnv = new CredentialStore(filePath, {
        OPENAI_API_KEY: "sk-fallback-5555",
      });
      assert.deepEqual(await withEnv.status(), {
        configured: true,
        source: "env",
        hint: "sk-...5555",
      });

      const withoutEnv = new CredentialStore(filePath, {});
      assert.deepEqual(await withoutEnv.status(), {
        configured: false,
        source: "none",
        hint: null,
      });
    });
  });

  test("clear removes file idempotently and reverts to env/none", async () => {
    await withTempDir(async (dir) => {
      const filePath = join(dir, "credentials.json");
      const store = new CredentialStore(filePath, {
        OPENAI_API_KEY: "sk-env-9876543210",
      });
      await store.save("sk-saved-11112222");
      const afterClear = await store.clear();
      assert.deepEqual(afterClear, {
        configured: true,
        source: "env",
        hint: "sk-...3210",
      });
      const secondClear = await store.clear();
      assert.deepEqual(secondClear, afterClear);
    });
  });
});
