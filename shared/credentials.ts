import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const credentialStatusSchema = z.object({
  configured: z.boolean(),
  source: z.enum(["saved", "env", "none"]),
  hint: z.string().nullable(),
});

export type CredentialStatus = z.infer<typeof credentialStatusSchema>;

export const credentialsStatusRpc = defineRpc({
  name: "credentials.status",
  permissions: ["daemon.read"],
  input: z.object({}),
  output: credentialStatusSchema,
});

export const credentialsSaveRpc = defineRpc({
  name: "credentials.save",
  permissions: ["daemon.manage"],
  input: z.object({
    apiKey: z.string().min(1),
  }),
  output: credentialStatusSchema,
});

export const credentialsClearRpc = defineRpc({
  name: "credentials.clear",
  permissions: ["daemon.manage"],
  input: z.object({}),
  output: credentialStatusSchema,
});
