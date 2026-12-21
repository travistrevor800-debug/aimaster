const promptInput = document.getElementById("prompt");
const generateBtn = document.getElementById("generateBtn");
const chatMessages = document.getElementById("chatMessages");
const typingIndicator = document.getElementById("typingIndicator");
const newChatBtn = document.getElementById("newChatBtn");
const topNewChatBtn = document.getElementById("topNewChatBtn");
let conversation = [];
let connectedProvider = null;
let providerApiKey = "";
let providerModel = "";
const providerCredentials = Object.create(null);
const providerDialog = document.getElementById("providerDialog");
const providerSelect = document.getElementById("providerSelect");
const modelInput = document.getElementById("modelInput");
const apiKeyInput = document.getElementById("apiKeyInput");
const providerStatus = document.getElementById("providerStatus");
const providerDefaults = { openai:"gpt-4.1-mini", anthropic:"claude-3-5-haiku-latest", google:"gemini-2.5-flash", openrouter:"openai/gpt-4.1-mini", deepseek:"deepseek-chat", xai:"grok-3-mini" };
function updateProviderLabel() { document.getElementById("activeProviderLabel").textContent = connectedProvider ? `${connectedProvider.toUpperCase()} · ${providerModel}` : "No model connected"; }

async function sendMessage() {
  const prompt = promptInput.value.trim();
  if (!prompt) return;
  addMessage("user", prompt);
  conversation.push({ role: "user", content: prompt });
  promptInput.value = "";
  autoResize();
  generateBtn.disabled = true;
  showTyping();
  try {
    const taskPrompt = buildConversationPrompt();
    const operationalTask = /\\b(scan|audit|inspect|enumerate|check|diagnose|troubleshoot|configure|install|update|run|execute|test|monitor|secure|harden|analyse|analyze)\\b/i.test(prompt);
    const endpoint = operationalTask ? "/api/ai/agent/plan" : "/api/ai/generate";
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: operationalTask ? prompt : taskPrompt, type: "text", ...(connectedProvider ? { provider: connectedProvider, apiKey: providerApiKey, model: providerModel } : {}) })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || data.error || "Generation failed");
    hideTyping();
    let answer = data.content || "No response was returned.";
    if (data.plan) {
      const steps = data.plan.steps.map((step, index) => `${index + 1}. ${step.title} — ${step.description}${step.requiresApproval ? " [approval required]" : ""}`).join("\\n");
      answer = `**Task plan: ${data.plan.summary}**\\n\\n${steps || "No steps were proposed."}\\n\\n${data.plan.missingInformation.length ? "Before proceeding, I need: " + data.plan.missingInformation.join("; ") + ".\\n\\n" : ""}${data.execution.message}`;
    }
    addMessage("ai", answer);
    conversation.push({ role: "assistant", content: answer });
  } catch (error) {
    hideTyping();
    addMessage("error", `Request failed.\n\n${error.message}`);
  } finally {
    generateBtn.disabled = false;
    promptInput.focus();
  }
}

function buildConversationPrompt() {
  if (conversation.length <= 1) return conversation[0]?.content || "";
  return `You are BUTCHERAI, an AI assistant operating within BUTCHERAI Cyber Lab.
Assist with software development, defensive security research, and authorised testing.
Require clear authorisation and controlled scope before suggesting intrusive testing.
Continue the conversation naturally.

Conversation:
${conversation.map(message => `${message.role === "user" ? "User" : "BUTCHERAI"}: ${message.content}`).join("\n\n")}

BUTCHERAI:`;
}

function addMessage(type, text) {
  const welcome = document.getElementById("welcomeScreen");
  if (welcome) welcome.remove();
  const message = document.createElement("div");
  message.className = `chat-message ${type}-message`;
  const safe = escapeHtml(text);
  if (type === "user") {
    message.innerHTML = `<div class="message-avatar user-message-avatar">You</div><div class="message-content">${safe}</div>`;
  } else if (type === "ai") {
    message.innerHTML = `<div class="message-avatar ai-message-avatar">B</div><div class="message-content">${safe.replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>").replace(/\n/g, "<br>")}</div>`;
  } else {
    message.innerHTML = `<div class="message-avatar error-message-avatar">!</div><div class="message-content">${safe}</div>`;
  }
  chatMessages.appendChild(message);
  scrollToBottom();
}

function showTyping() { typingIndicator.classList.remove("hidden"); scrollToBottom(); }
function hideTyping() { typingIndicator.classList.add("hidden"); }

function newChat() {
  conversation = [];
  chatMessages.innerHTML = `<div id="welcomeScreen" class="welcome-screen"><div class="welcome-avatar">B</div><h2>Enter the Cyber Lab.</h2><p>Your unified AI workspace for development, security research, analysis and controlled automation. Connect a model provider to get started.</p><div class="suggestions"><button class="suggestion" data-prompt="Help me analyse and debug a software project.">⌘ Code analysis</button><button class="suggestion" data-prompt="Explain a cybersecurity concept in a safe, authorised lab context.">◇ Security research</button><button class="suggestion" data-prompt="Help me design a controlled test environment.">▦ Lab planning</button><button class="suggestion" data-prompt="Compare approaches for solving this technical problem.">⌁ Technical reasoning</button></div></div>`;
  attachSuggestionEvents();
  promptInput.value = "";
  autoResize();
  promptInput.focus();
}

function attachSuggestionEvents() {
  document.querySelectorAll(".suggestion").forEach(button => {
    button.addEventListener("click", () => {
      promptInput.value = button.dataset.prompt;
      autoResize();
      promptInput.focus();
    });
  });
}

function autoResize() {
  promptInput.style.height = "auto";
  promptInput.style.height = Math.min(promptInput.scrollHeight, 180) + "px";
}

function escapeHtml(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#039;");
}
function scrollToBottom() {
  setTimeout(() => { chatMessages.scrollTop = chatMessages.scrollHeight; }, 50);
}

promptInput.addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); sendMessage(); }
});
promptInput.addEventListener("input", autoResize);
generateBtn.addEventListener("click", sendMessage);
newChatBtn.addEventListener("click", newChat);
topNewChatBtn.addEventListener("click", newChat);

document.querySelectorAll(".nav-item").forEach(button => {
  button.addEventListener("click", () => {
    document.querySelectorAll(".nav-item").forEach(item => item.classList.remove("active"));
    button.classList.add("active");
  });
});
attachSuggestionEvents();
updateProviderLabel();

function loadProviderForm(provider) {
  const saved = providerCredentials[provider];
  modelInput.value = saved?.model || providerDefaults[provider] || "";
  apiKeyInput.value = saved?.apiKey || "";
  providerStatus.textContent = "";
}

document.getElementById("providerSettingsBtn").addEventListener("click", () => {
  providerSelect.value = connectedProvider || "openai";
  loadProviderForm(providerSelect.value);
  providerDialog.showModal();
});
document.getElementById("closeProviderDialog").addEventListener("click", () => providerDialog.close());
providerSelect.addEventListener("change", () => loadProviderForm(providerSelect.value));
document.getElementById("testProviderBtn").addEventListener("click", async () => {
  const provider = providerSelect.value, apiKey = apiKeyInput.value.trim(), model = modelInput.value.trim();
  if (!apiKey) { providerStatus.textContent = "Enter an API key first."; return; }
  providerStatus.textContent = "Testing connection…";
  try {
    const response = await fetch("/api/ai/providers/test", { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({provider,apiKey,model}) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Connection test failed.");
    providerStatus.textContent = "✓ " + data.message;
  } catch (error) { providerStatus.textContent = "Connection failed: " + error.message; }
});
document.getElementById("clearProviderBtn").addEventListener("click", () => {
  const provider = providerSelect.value;
  delete providerCredentials[provider];
  apiKeyInput.value = "";
  if (connectedProvider === provider) {
    connectedProvider = null;
    providerApiKey = "";
    providerModel = "";
    updateProviderLabel();
  }
  providerStatus.textContent = "Key cleared from this page session.";
});
document.getElementById("saveProviderBtn").addEventListener("click", () => {
  const provider = providerSelect.value;
  const key = apiKeyInput.value.trim();
  if (!key) { providerStatus.textContent = "Enter an API key first."; return; }
  const model = modelInput.value.trim() || providerDefaults[provider];
  providerCredentials[provider] = { apiKey: key, model };
  connectedProvider = provider;
  providerApiKey = key;
  providerModel = model;
  updateProviderLabel();
  providerDialog.close();
});



/* Dark Web Lab: safety guide only; browsing remains in the separately installed Tor Browser. */
const darkwebDialog = document.getElementById("darkwebDialog");
const darkwebNav = document.querySelector('[data-page="darkweb"]');
function openDarkwebGuide() {
  if (darkwebDialog && !darkwebDialog.open) darkwebDialog.showModal();
}
darkwebNav?.addEventListener("click", () => {
  document.querySelectorAll(".nav-item").forEach(item => item.classList.remove("active"));
  darkwebNav.classList.add("active");
  openDarkwebGuide();
});
document.getElementById("closeDarkwebDialog")?.addEventListener("click", () => darkwebDialog.close());
document.getElementById("darkwebDoneBtn")?.addEventListener("click", () => darkwebDialog.close());


/* Security Workbench is an additive feature; existing chat, provider and Dark Web Lab flows remain intact. */
const securityDialog = document.getElementById("securityDialog");
const securityNav = document.querySelector('[data-page="security"]');
const securityReportForm = document.getElementById("securityReportForm");
let latestSecurityReport = "";
async function openSecurityWorkbench() {
  if (!securityDialog) return;
  securityDialog.showModal();
  const list = document.getElementById("securityToolList");
  if (list.dataset.loaded) return;
  try {
    const response = await fetch("/api/ai/security/tools", { headers: { "Accept": "application/json" } });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not load tools.");
    list.innerHTML = data.tools.map(tool => `<article class="security-tool"><div><strong>${escapeHtml(tool.name)}</strong><small>${escapeHtml(tool.purpose)}</small></div><span class="tool-state">${escapeHtml(tool.execution)}</span></article>`).join("");
    list.dataset.loaded = "true";
  } catch (error) {
    list.textContent = "Tool catalog unavailable: " + error.message;
  }
}
securityNav?.addEventListener("click", () => {
  document.querySelectorAll(".nav-item").forEach(item => item.classList.remove("active"));
  securityNav.classList.add("active");
  openSecurityWorkbench();
});
document.getElementById("closeSecurityDialog")?.addEventListener("click", () => securityDialog.close());
securityReportForm?.addEventListener("submit", async event => {
  event.preventDefault();
  const status = document.getElementById("securityReportStatus");
  const button = document.getElementById("buildSecurityReportBtn");
  const value = id => document.getElementById(id).value.trim();
  const payload = {
    permissionConfirmed: document.getElementById("permissionConfirmed").checked,
    engagement: { owner:value("reportOwner"), target:value("reportTarget"), scope:value("reportScope"), authorizationReference:value("permissionRef") },
    finding: {
      title:value("findingTitle"), severity:value("findingSeverity"), affectedAsset:value("findingAsset"),
      description:value("findingDescription"), evidence:value("findingEvidence"),
      reproductionSteps:value("findingSteps").split("\n").map(s=>s.trim()).filter(Boolean),
      impact:value("findingImpact"), remediation:value("findingFix"), retestStatus:value("retestStatus")
    }
  };
  button.disabled = true;
  status.textContent = "Preparing report…";
  try {
    const response = await fetch("/api/ai/security/report", { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(payload) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Report generation failed.");
    latestSecurityReport = data.report;
    const preview = document.getElementById("securityReportPreview");
    preview.textContent = latestSecurityReport;
    preview.classList.remove("hidden");
    document.getElementById("downloadSecurityReport").classList.remove("hidden");
    status.textContent = "Report prepared. Review it carefully before sharing.";
  } catch (error) { status.textContent = error.message; }
  finally { button.disabled = false; }
});
document.getElementById("downloadSecurityReport")?.addEventListener("click", () => {
  if (!latestSecurityReport) return;
  const blob = new Blob([latestSecurityReport], {type:"text/markdown;charset=utf-8"});
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "butcherai-security-finding.md";
  anchor.click();
  URL.revokeObjectURL(url);
});
