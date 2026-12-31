import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { exchangeWebRtcSdp } from "../server/realtime-webrtc";

describe("exchangeWebRtcSdp", () => {
  test("POSTs multipart/form-data sdp + session to /realtime/calls and returns answer + callId", async () => {
    let capturedUrl = "";
    let capturedAuth = "";
    let capturedSdp = "";
    let capturedSession = "";

    const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
      capturedUrl = String(url);
      const headers = new Headers(init?.headers);
      capturedAuth = headers.get("authorization") ?? "";
      const body = init?.body as FormData;
      assert.ok(body instanceof FormData, "body should be FormData");
      const sdpPart = body.get("sdp");
      const sessionPart = body.get("session");
      assert.equal(typeof sdpPart, "string", "sdp must be a plain form field string, not a Blob/File");
      assert.equal(typeof sessionPart, "string", "session must be a plain JSON string, not a Blob/File");
      capturedSdp = sdpPart as string;
      capturedSession = sessionPart as string;
      return new Response("v=0\r\ns=answer\r\n", {
        status: 201,
        headers: {
          "content-type": "application/sdp",
          location: "/v1/realtime/calls/rtc_call_123",
        },
      });
    }) as typeof fetch;

    const res = await exchangeWebRtcSdp({
      baseUrl: "https://api.openai.com/v1/",
      apiKey: "sk-secret-value-9999",
      sdpOffer: "v=0\r\ns=offer\r\n",
      sessionConfig: { type: "realtime", model: "gpt-realtime" },
      fetchImpl: fakeFetch,
    });

    assert.equal(capturedUrl, "https://api.openai.com/v1/realtime/calls");
    assert.equal(capturedAuth, "Bearer sk-secret-value-9999");
    assert.equal(capturedSdp, "v=0\r\ns=offer\r\n");
    assert.deepEqual(JSON.parse(capturedSession), { type: "realtime", model: "gpt-realtime" });
    assert.equal(res.sdpAnswer, "v=0\r\ns=answer\r\n");
    assert.equal(res.callId, "rtc_call_123");
  });

  test("redacts API keys and bearer tokens from upstream error messages", async () => {
    const fakeFetch = (async () => {
      return new Response(
        JSON.stringify({
          error: {
            message: "Invalid Authorization: Bearer sk-secret-leak-1234567890",
          },
        }),
        { status: 401, statusText: "Unauthorized" },
      );
    }) as typeof fetch;

    await assert.rejects(
      () =>
        exchangeWebRtcSdp({
          baseUrl: "https://api.openai.com/v1",
          apiKey: "sk-secret-leak-1234567890",
          sdpOffer: "v=0\r\n",
          sessionConfig: { type: "realtime", model: "gpt-realtime" },
          fetchImpl: fakeFetch,
        }),
      (err: Error) => {
        assert.match(err.message, /401/);
        assert.doesNotMatch(err.message, /sk-secret-leak-1234567890/);
        return true;
      },
    );
  });

  test("aborts hung SDP fetch after timeoutMs", async () => {
    let signalAborted = false;
    const hungFetch = ((_url: string | URL, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          signalAborted = true;
          reject(new Error("Request timed out"));
        });
      });
    }) as typeof fetch;

    await assert.rejects(
      () =>
        exchangeWebRtcSdp({
          baseUrl: "https://api.openai.com/v1",
          apiKey: "sk-timeout-1234",
          sdpOffer: "v=0\r\n",
          sessionConfig: { type: "realtime", model: "gpt-realtime" },
          fetchImpl: hungFetch,
          timeoutMs: 30,
        }),
      /timed out/i,
    );
    assert.equal(signalAborted, true);
  });
});
