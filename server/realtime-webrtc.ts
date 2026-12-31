import { normalizeRealtimeEndpoints } from "./session-config";

export function redactSecret(text: string, apiKey?: string): string {
  let out = text;
  if (apiKey && apiKey.trim().length > 0) {
    out = out.split(apiKey.trim()).join("[REDACTED]");
  }
  out = out.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]");
  out = out.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "sk-[REDACTED]");
  return out;
}

function extractCallId(locationHeader: string | null): string | null {
  if (!locationHeader) return null;
  const trimmed = locationHeader.trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  const segments = trimmed.split("/");
  return segments[segments.length - 1] || null;
}

export async function exchangeWebRtcSdp(input: {
  baseUrl: string;
  apiKey: string;
  sdpOffer: string;
  sessionConfig: Record<string, unknown>;
  fetchImpl?: typeof fetch;
}): Promise<{ sdpAnswer: string; callId: string | null }> {
  const { callsHttpUrl } = normalizeRealtimeEndpoints(input.baseUrl);
  const fetchFn = input.fetchImpl ?? fetch;

  const formData = new FormData();
  formData.append("sdp", new Blob([input.sdpOffer], { type: "application/sdp" }));
  formData.append(
    "session",
    new Blob([JSON.stringify(input.sessionConfig)], { type: "application/json" }),
  );

  const response = await fetchFn(callsHttpUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.apiKey}`,
    },
    body: formData,
  });

  const bodyText = await response.text();
  if (!response.ok) {
    const snippet = redactSecret(bodyText.slice(0, 500), input.apiKey);
    throw new Error(
      `OpenAI Realtime WebRTC handshake failed (HTTP ${response.status} ${response.statusText}): ${snippet}`,
    );
  }

  return {
    sdpAnswer: bodyText,
    callId: extractCallId(response.headers.get("location")),
  };
}
