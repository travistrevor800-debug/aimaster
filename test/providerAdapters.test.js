import test from "node:test";
import assert from "node:assert/strict";
import { generateWithProvider, providerCatalog } from "../providerAdapters.js";

test("provider catalog lists all supported providers", () => {
  const ids = providerCatalog().map((item) => item.id);
  assert.deepEqual(ids, ["openai", "anthropic", "google", "openrouter", "deepseek", "xai"]);
});

test("rejects unknown providers and malformed keys before network access", async () => {
  await assert.rejects(
    generateWithProvider({ provider: "unknown", apiKey: "abcdefgh", prompt: "hello" }),
    /Unsupported provider/
  );
  await assert.rejects(
    generateWithProvider({ provider: "openai", apiKey: "short", prompt: "hello" }),
    /valid provider API key/
  );
});

for (const provider of ["openai", "anthropic", "google", "openrouter", "deepseek", "xai"]) {
  test(`${provider} request is formatted and parsed`, async () => {
    const originalFetch = globalThis.fetch;
    let requestUrl = "";
    let requestOptions;
    globalThis.fetch = async (url, options) => {
      requestUrl = String(url);
      requestOptions = options;
      const payload = provider === "anthropic"
        ? { content: [{ type: "text", text: "adapter ok" }] }
        : provider === "google"
          ? { candidates: [{ content: { parts: [{ text: "adapter ok" }] } }] }
          : { choices: [{ message: { content: "adapter ok" } }] };
      return { ok: true, status: 200, json: async () => payload };
    };
    try {
      const result = await generateWithProvider({
        provider, apiKey: "test-key-12345678", model: "test-model", prompt: "hello"
      });
      assert.equal(result.content, "adapter ok");
      assert.equal(result.provider, provider);
      assert.equal(result.model, "test-model");
      assert.equal(requestOptions.method, "POST");
      assert.equal(requestOptions.headers["Content-Type"], "application/json");
      if (provider === "anthropic") {
        assert.equal(requestOptions.headers["x-api-key"], "test-key-12345678");
        assert.equal(requestOptions.headers["anthropic-version"], "2023-06-01");
      } else if (provider === "google") {
        assert.equal(requestOptions.headers["x-goog-api-key"], "test-key-12345678");
        assert.equal(requestUrl.includes("test-key-12345678"), false);
      } else {
        assert.equal(requestOptions.headers.Authorization, "Bearer test-key-12345678");
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
}

test("provider errors preserve HTTP status without exposing the key", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: false, status: 401, json: async () => ({ error: { message: "Invalid credential" } })
  });
  try {
    await assert.rejects(
      generateWithProvider({ provider: "openai", apiKey: "test-key-12345678", prompt: "hello" }),
      (error) => error.status === 401 && /Invalid credential/.test(error.message)
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
