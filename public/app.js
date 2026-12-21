const promptInput = document.getElementById("prompt");
const generateBtn = document.getElementById("generateBtn");
const chatMessages = document.getElementById("chatMessages");
const typingIndicator = document.getElementById("typingIndicator");
const newChatBtn = document.getElementById("newChatBtn");
const topNewChatBtn = document.getElementById("topNewChatBtn");
let conversation = [];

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
    const response = await fetch("/api/ai/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: buildConversationPrompt(), type: "text" })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || data.error || "Generation failed");
    hideTyping();
    const answer = data.content || "No response was returned.";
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
