const promptInput = document.getElementById("prompt");
const generateBtn = document.getElementById("generateBtn");
const chatMessages = document.getElementById("chatMessages");
const newChatBtn = document.getElementById("newChatBtn");
// The chat survives a refresh; API keys do not.
function loadChat() {
  try { return JSON.parse(localStorage.getItem("butcherai.chat") || "[]").filter(m => typeof m?.content === "string"); } catch { return []; }
}
function saveChat() {
  try { localStorage.setItem("butcherai.chat", JSON.stringify(conversation.slice(-40))); } catch {}
}
let conversation = loadChat();
let connectedProvider = "openrouter";
let providerApiKey = ""; // The server-side OpenRouter key is used; no personal key is sent.
let providerModel = "openrouter/free";
const providerCredentials = Object.create(null);
const providerDialog = document.getElementById("providerDialog");
const providerSelect = document.getElementById("providerSelect");
const modelInput = document.getElementById("modelInput");
const apiKeyInput = document.getElementById("apiKeyInput");
const providerStatus = document.getElementById("providerStatus");
const providerDefaults = { openai:"gpt-6-luna", anthropic:"claude-haiku-5-5", google:"gemini-3.8-flash", openrouter:"", deepseek:"deepseek-flash", xai:"grok-3-mini" };
const planToggle = document.getElementById("planToggle");
const sidebar = document.getElementById("sidebar");
const menuBtn = document.getElementById("menuBtn");
const welcome = document.getElementById("welcomeScreen");
const sendIcon = generateBtn.innerHTML;
let pending = null; // AbortController for the request in flight

function updateProviderLabel() {
  document.getElementById("activeProviderLabel").textContent = connectedProvider ? "Model connected" : "Connect model";
  document.getElementById("providerSettingsBtn").classList.toggle("connected", Boolean(connectedProvider));
}

function setBusy(busy) {
  generateBtn.innerHTML = busy ? '<span class="stop-square"></span>' : sendIcon;
  generateBtn.setAttribute("aria-label", busy ? "Stop response" : "Send message");
}

async function sendMessage() {
  const prompt = promptInput.value.trim();
  if (!prompt || pending) return;
  const projectIntent = /\b(?:create|start|scaffold|build)\b.{0,100}\b(?:new project|new repo|new repository|website|web app|application)\b/i.test(prompt);
  if (projectIntent && typeof window.openProjectBuilderFromPrompt === "function") {
    addMessage("user", prompt);
    window.openProjectBuilderFromPrompt(prompt);
    addMessage("ai", "I’ve opened the project builder with your request. BUTCHERAI will prepare the starter files first, then ask you to confirm before creating the GitHub repository or writing any files.");
    return;
  }

  const planning = planToggle.getAttribute("aria-pressed") === "true";
  if (planning && !connectedProvider) { openProviderDialog(); return; }

  addMessage("user", prompt);
  const turn = { role: "user", content: prompt };
  conversation.push(turn);
  promptInput.value = "";
  autoResize();
  const controller = pending = new AbortController();
  setBusy(true);
  const typing = addTyping();
  try {
    const response = await fetch(planning ? "/api/ai/agent/plan" : "/api/ai/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({ prompt: planning ? prompt : memoryContext() + buildConversationPrompt(), type: "text", ...(connectedProvider ? { provider: connectedProvider, apiKey: providerApiKey, model: providerModel } : {}) })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.message || data.error || `Request failed (${response.status}).`);
    const answer = data.plan ? formatPlan(data) : data.content || "No response was returned.";
    if (controller !== pending) return;
    addMessage("ai", answer);
    conversation.push({ role: "assistant", content: answer });
    saveChat();
  } catch (error) {
    if (controller !== pending) return;
    // Drop the unanswered turn so it is not resent, and let the person retry it.
    conversation = conversation.filter(message => message !== turn);
    if (!promptInput.value) { promptInput.value = prompt; autoResize(); }
    addMessage("error", error.name === "AbortError" ? "Stopped." : error.message);
  } finally {
    typing.remove();
    if (controller === pending) { pending = null; setBusy(false); }
  }
}

function formatPlan({ plan, execution }) {
  const steps = plan.steps.map((step, i) => `${i + 1}. **${step.title}**: ${step.description}${step.requiresApproval ? " (approval required)" : ""}${step.command ? "\n```\n" + step.command + "\n```" : ""}`).join("\n");
  const missing = plan.missingInformation.length ? `\n\nBefore proceeding, I need: ${plan.missingInformation.join("; ")}.` : "";
  const risk = plan.riskLevel ? `\n\n**Risk level: ${plan.riskLevel}**` : "";
  const warnings = plan.warnings?.length ? `\n\n**Warnings**\n${plan.warnings.map(w => "- " + w).join("\n")}` : "";
  return `**Task plan: ${plan.summary}**${risk}\n\n${steps || "No steps were proposed."}${warnings}${missing}\n\n${execution.message}`;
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

// All model text is escaped first; only the tags added here reach the DOM.
function renderMarkdown(text) {
  return text.split("```").map((part, i) => {
    if (i % 2) return `<div class="code"><button type="button" class="copy">Copy</button><pre><code>${escapeHtml(part.replace(/^[\w+#.-]*\n/, "").replace(/\n$/, ""))}</code></pre></div>`;
    return escapeHtml(part.trim())
      .replace(/`([^`\n]+)`/g, "<code>$1</code>")
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/^#{1,4} (.+)$/gm, "<strong>$1</strong>");
  }).join("");
}

function appendMessage(className, html) {
  welcome.remove();
  const message = document.createElement("div");
  message.className = `chat-message ${className}`;
  message.innerHTML = html;
  chatMessages.appendChild(message);
  chatMessages.scrollTop = chatMessages.scrollHeight;
  return message;
}

function addMessage(type, text) {
  return appendMessage(`${type}-message`, `<div class="message-content">${type === "ai" ? renderMarkdown(text) : escapeHtml(text)}</div>`);
}

function addTyping() {
  return appendMessage("typing", '<span></span><span></span><span></span>');
}

chatMessages.addEventListener("click", async event => {
  const button = event.target.closest(".copy");
  if (!button) return;
  try { await navigator.clipboard.writeText(button.nextElementSibling.textContent); button.textContent = "Copied"; }
  catch { button.textContent = "Copy failed"; }
});

function newChat() {
  pending?.abort();
  pending = null;
  setBusy(false);
  conversation = [];
  saveChat();
  showPage("chat");
  chatMessages.replaceChildren(welcome);
  promptInput.value = "";
  autoResize();
  setMenu(false);
}

function setMenu(open) {
  sidebar.classList.toggle("open", open);
  menuBtn.setAttribute("aria-expanded", String(open));
}

function autoResize() {
  promptInput.style.height = "auto";
  promptInput.style.height = Math.min(promptInput.scrollHeight, 180) + "px";
}

function escapeHtml(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#039;");
}

const touchDevice = matchMedia("(pointer: coarse)");
promptInput.addEventListener("keydown", event => {
  // On phones Enter makes a new line; the send button sends.
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing && !touchDevice.matches) { event.preventDefault(); sendMessage(); }
});
promptInput.addEventListener("input", autoResize);
generateBtn.addEventListener("click", () => pending ? pending.abort() : sendMessage());
newChatBtn.addEventListener("click", newChat);
menuBtn.addEventListener("click", () => setMenu(!sidebar.classList.contains("open")));
document.getElementById("scrim").addEventListener("click", () => setMenu(false));
document.addEventListener("keydown", event => { if (event.key === "Escape") setMenu(false); });
planToggle.addEventListener("click", () => planToggle.setAttribute("aria-pressed", String(planToggle.getAttribute("aria-pressed") !== "true")));
document.querySelectorAll(".suggestion").forEach(button => button.addEventListener("click", () => {
  promptInput.value = button.dataset.prompt;
  autoResize();
  promptInput.focus();
}));
document.querySelectorAll(".nav-item").forEach(button => button.addEventListener("click", () => setMenu(false)));
updateProviderLabel();
if (conversation.length) conversation.forEach(m => addMessage(m.role === "user" ? "user" : "ai", m.content));

// Sign out through Neon Managed Auth and clear local provider state.
async function signOutFromWorkspace(button) {
  if (button) {
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
  }
  try {
    const response = await fetch("/api/auth/sign-out", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      cache: "no-store"
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}));
      throw new Error(detail.message || detail.error || "Could not sign out. Please try again.");
    }
    connectedProvider = null;
    providerApiKey = "";
    providerModel = "";
    Object.keys(providerCredentials).forEach(key => delete providerCredentials[key]);
    location.replace("/login");
  } catch (error) {
    if (button) {
      button.disabled = false;
      button.removeAttribute("aria-busy");
    }
    window.alert(error.message || "Could not sign out. Please try again.");
  }
}
document.getElementById("logoutBtn")?.addEventListener("click", event => signOutFromWorkspace(event.currentTarget));
document.getElementById("topLogoutBtn")?.addEventListener("click", event => signOutFromWorkspace(event.currentTarget));

function loadProviderForm(provider) {
  const saved = providerCredentials[provider];
  modelInput.value = saved?.model || providerDefaults[provider] || "";
  apiKeyInput.value = saved?.apiKey || "";
  providerStatus.textContent = "";
}

function openProviderDialog() {
  providerSelect.value = connectedProvider || "openai";
  loadProviderForm(providerSelect.value);
  providerDialog.showModal();
}
document.getElementById("providerSettingsBtn").addEventListener("click", openProviderDialog);
document.querySelector('[data-page="settings"]').addEventListener("click", openProviderDialog);
document.getElementById("closeProviderDialog").addEventListener("click", () => providerDialog.close());
providerSelect.addEventListener("change", () => loadProviderForm(providerSelect.value));
document.getElementById("testProviderBtn").addEventListener("click", async () => {
  const provider = providerSelect.value, apiKey = apiKeyInput.value.trim(), model = modelInput.value.trim();
  if (!apiKey && !(provider === "openrouter")) { providerStatus.textContent = "Enter an API key first."; return; }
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
document.getElementById("providerForm").addEventListener("submit", event => {
  event.preventDefault();
  const provider = providerSelect.value;
  const key = apiKeyInput.value.trim();
  if (!key && provider !== "openrouter") { providerStatus.textContent = "Enter an API key first."; return; }
  const model = modelInput.value.trim() || providerDefaults[provider];
  providerCredentials[provider] = { apiKey: key, model };
  connectedProvider = provider;
  providerApiKey = key;
  providerModel = model;
  updateProviderLabel();
  providerDialog.close();
});



/* Tor Safety Guide: safety guide only; browsing remains in the separately installed Tor Browser. */
const darkwebDialog = document.getElementById("darkwebDialog");
const darkwebNav = document.querySelector('[data-page="darkweb"]');
function openDarkwebGuide() {
  if (darkwebDialog && !darkwebDialog.open) darkwebDialog.showModal();
}
darkwebNav?.addEventListener("click", () => {
  openDarkwebGuide();
});
document.getElementById("closeDarkwebDialog")?.addEventListener("click", () => darkwebDialog.close());
document.getElementById("darkwebDoneBtn")?.addEventListener("click", () => darkwebDialog.close());


/* Security Workbench is an additive feature; existing chat, provider and Tor Safety Guide flows remain intact. */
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
