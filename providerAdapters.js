const providers = {
  openai: { label: "OpenAI", base: "https://api.openai.com/v1", model: "gpt-6-luna" },
  anthropic: { label: "Anthropic Claude", base: "https://api.anthropic.com/v1", model: "claude-haiku-5-5" },
  google: { label: "Google Gemini", base: "https://generativelanguage.googleapis.com/v1beta", model: "gemini-3.8-flash" },
  openrouter: { label: "OpenRouter", base: "https://openrouter.ai/api/v1", model: "openai/gpt-6-luna" },
  deepseek: { label: "DeepSeek", base: "https://api.deepseek.com/v1", model: "deepseek-flash" },
  xai: { label: "xAI Grok", base: "https://api.x.ai/v1", model: "grok-3-mini" }
};

export function providerCatalog() {
  return Object.entries(providers).map(([id, p]) => ({
    id,
    label: p.label,
    defaultModel: id === "openrouter" ? (process.env.AI_COST_MODE === "free" ? "openrouter/free" : (process.env.OPENROUTER_MODEL || p.model)) : p.model,
    serverConfigured: id === "openrouter" ? Boolean(process.env.OPENROUTER_API_KEY) : false
  }));
}

export async function generateWithProvider({ provider: requestedProvider, apiKey, model, prompt }) {
  // Free mode routes all text generation through OpenRouter and ignores paid model overrides.
  const provider = process.env.AI_COST_MODE === "free" ? "openrouter" : requestedProvider;
  const config = providers[provider];
  if (!config) throw new Error("Unsupported provider.");
  const serverOpenRouterKey = provider === "openrouter" ? process.env.OPENROUTER_API_KEY : "";
  const effectiveKey = typeof apiKey === "string" && apiKey.trim() ? apiKey.trim() : serverOpenRouterKey;
  if (typeof effectiveKey !== "string" || effectiveKey.length < 8 || effectiveKey.length > 4096) {
    throw new Error(provider === "openrouter"
      ? "Connect OpenRouter with a user key or configure OPENROUTER_API_KEY on the server."
      : "Enter a valid provider API key.");
  }
  const selectedModel = provider === "openrouter" && process.env.AI_COST_MODE === "free"
    ? "openrouter/free"
    : typeof model === "string" && model.trim()
      ? model.trim().slice(0, 160)
      : provider === "openrouter" ? (process.env.OPENROUTER_MODEL || config.model) : config.model;
  const headers = { "Content-Type": "application/json" };
  let url;
  let body;

  if (provider === "anthropic") {
    url = config.base + "/messages";
    headers["x-api-key"] = effectiveKey;
    headers["anthropic-version"] = "2023-06-01";
    body = { model: selectedModel, max_tokens: 4000, messages: [{ role: "user", content: prompt }] };
  } else if (provider === "google") {
    url = config.base + "/models/" + encodeURIComponent(selectedModel) + ":generateContent";
    headers["x-goog-api-key"] = effectiveKey;
    body = { contents: [{ parts: [{ text: prompt }] }] };
  } else {
    url = config.base + "/chat/completions";
    headers.Authorization = "Bearer " + effectiveKey;
    if (provider === "openrouter") { headers["HTTP-Referer"] = process.env.APP_URL || "https://butcherai.vercel.app"; headers["X-Title"] = "BUTCHERAI"; }
    body = { model: selectedModel, messages: [{ role: "user", content: prompt }] };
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
