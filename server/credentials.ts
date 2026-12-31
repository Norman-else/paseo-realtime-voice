import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { CredentialStatus } from "../shared/credentials";

const storedCredentialsSchema = z.object({
  apiKey: z.string().trim().min(1),
});

export function defaultCredentialsPath(dataDir?: string): string {
  if (dataDir && dataDir.trim().length > 0) {
    return join(dataDir, "credentials.json");
  }
  return join(
    process.env.PASEO_HOME ?? join(homedir(), ".paseo"),
    "plugin-data",
    "paseo-realtime-voice",
    "credentials.json",
  );
}

export function maskApiKey(key: string): string {
  const trimmed = key.trim();
  if (trimmed.length < 8) return "****";
  const prefix = trimmed.startsWith("sk-") ? "sk-" : trimmed.slice(0, 3);
  return `${prefix}...${trimmed.slice(-4)}`;
}

export class CredentialStore {
  constructor(
    private readonly filePath: string,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  private async readSavedKey(): Promise<string | null> {
    let raw: string;
    try {
      raw = await readFile(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      return null;
    }
    try {
      const parsed = storedCredentialsSchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data.apiKey : null;
    } catch {
      return null;
    }
  }

  private readEnvKey(): string | null {
    const value = this.env.OPENAI_API_KEY?.trim();
    return value && value.length > 0 ? value : null;
  }

  async resolveApiKey(): Promise<string | null> {
    return (await this.readSavedKey()) ?? this.readEnvKey();
  }

  async status(): Promise<CredentialStatus> {
    const saved = await this.readSavedKey();
    if (saved) {
      return { configured: true, source: "saved", hint: maskApiKey(saved) };
    }
    const fromEnv = this.readEnvKey();
    if (fromEnv) {
      return { configured: true, source: "env", hint: maskApiKey(fromEnv) };
    }
    return { configured: false, source: "none", hint: null };
  }

  async save(apiKey: string): Promise<CredentialStatus> {
    const trimmed = apiKey.trim();
    if (!trimmed) {
      throw new Error("API key cannot be empty.");
    }
    await mkdir(dirname(this.filePath), { recursive: true, mode: 0o700 });
    const tempPath = `${this.filePath}.${randomUUID()}.tmp`;
    try {
      await writeFile(tempPath, `${JSON.stringify({ apiKey: trimmed })}\n`, {
        mode: 0o600,
        flag: "wx",
      });
      await rename(tempPath, this.filePath);
      await chmod(this.filePath, 0o600);
    } catch (error) {
      await unlink(tempPath).catch(() => {});
      throw error;
    }
    return this.status();
  }

  async clear(): Promise<CredentialStatus> {
    await unlink(this.filePath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    return this.status();
  }
}
