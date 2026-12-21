const providers = {
  openai: { label: "OpenAI", base: "https://api.openai.com/v1", model: "gpt-4.1-mini" },
  anthropic: { label: "Anthropic Claude", base: "https://api.anthropic.com/v1", model: "claude-3-5-haiku-latest" },
  google: { label: "Google Gemini", base: "https://generativelanguage.googleapis.com/v1beta", model: "gemini-2.5-flash" },
  openrouter: { label: "OpenRouter", base: "https://openrouter.ai/api/v1", model: "openai/gpt-4.1-mini" },
  deepseek: { label: "DeepSeek", base: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  xai: { label: "xAI Grok", base: "https://api.x.ai/v1", model: "grok-3-mini" }
};

export function providerCatalog() {
  return Object.entries(providers).map(([id, p]) => ({ id, label: p.label, defaultModel: p.model }));
}

export async function generateWithProvider({ provider, apiKey, model, prompt }) {
  const config = providers[provider];
  if (!config) throw new Error("Unsupported provider.");
  if (typeof apiKey !== "string" || apiKey.length < 8 || apiKey.length > 4096) {
    throw new Error("Enter a valid provider API key.");
  }
  const selectedModel = typeof model === "string" && model.trim() ? model.trim().slice(0, 160) : config.model;
  const headers = { "Content-Type": "application/json" };
  let url;
  let body;

  if (provider === "anthropic") {
    url = config.base + "/messages";
    headers["x-api-key"] = apiKey;
    headers["anthropic-version"] = "2023-06-01";
    body = { model: selectedModel, max_tokens: 1200, messages: [{ role: "user", content: prompt }] };
  } else if (provider === "google") {
    url = config.base + "/models/" + encodeURIComponent(selectedModel) + ":generateContent";
    headers["x-goog-api-key"] = apiKey;
    body = { contents: [{ parts: [{ text: prompt }] }] };
  } else {
    url = config.base + "/chat/completions";
    headers.Authorization = "Bearer " + apiKey;
    body = { model: selectedModel, messages: [{ role: "user", content: prompt }], temperature: 0.4 };
  }

  const response = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = data?.error?.message || data?.message || "Provider request failed (" + response.status + ").";
    const error = new Error(String(message).slice(0, 500));
    error.status = response.status;
    throw error;
  }

  let content = "";
  if (provider === "anthropic") content = data.content?.filter(x => x.type === "text").map(x => x.text).join("\n") || "";
  else if (provider === "google") content = data.candidates?.[0]?.content?.parts?.map(x => x.text || "").join("\n") || "";
  else content = data.choices?.[0]?.message?.content || "";
  if (!content) throw new Error("The provider returned no text.");
  return { content, model: selectedModel, provider };
}
