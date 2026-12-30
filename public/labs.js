/* Dashboard, Audio, Video, Image, Connectors and Memory pages.
   There is no database, so anything saved lives in this browser. Keys are never saved. */
const $ = id => document.getElementById(id);
const store = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem("butcherai." + key)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem("butcherai." + key, JSON.stringify(value)); return true; } catch { return false; } }
};
const titles = { chat: "Cyber Lab", dashboard: "Dashboard", audio: "Audio Lab", video: "Video Lab", images: "Image Lab", social: "Connectors", apps: "Connected apps", memory: "Memory" };

function showPage(name) {
  document.querySelectorAll("[data-view]").forEach(view => view.classList.toggle("hidden", view.dataset.view !== name));
  document.querySelectorAll(".nav-item").forEach(item => item.classList.toggle("active", item.dataset.page === name));
  document.querySelector(".topbar h1").textContent = titles[name];
  if (name !== "audio") window.speechSynthesis?.cancel();
  if (name === "dashboard") renderDashboard();
  setMenu(false);
}
document.querySelectorAll("[data-go]").forEach(button => button.addEventListener("click", () => showPage(button.dataset.go)));
document.querySelectorAll(".nav-item").forEach(button => {
  if (titles[button.dataset.page]) button.addEventListener("click", () => showPage(button.dataset.page));
});

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement("a"), { href: url, download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function postJson(url, body) {
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || data.error || `Request failed (${response.status}).`);
  return data;
}

async function askModel(prompt) {
  if (!connectedProvider) { openProviderDialog(); throw new Error("Connect a model first."); }
  return (await postJson("/api/ai/generate", { prompt, type: "text", provider: connectedProvider, apiKey: providerApiKey, model: providerModel })).content;
}

// Runs a button action once at a time and reports failures next to it.
function action(id, statusId, work) {
  $(id).addEventListener("click", async () => {
    const button = $(id), status = $(statusId);
    button.disabled = true;
    status.textContent = "Working…";
    try { status.textContent = (await work()) || ""; }
    catch (error) { status.textContent = error.message; }
    finally { button.disabled = false; }
  });
}

/* ---------- Memory ---------- */
let notes = store.get("notes", []);
function memoryContext() {
  if (!$("useMemory").checked || !notes.length) return "";
  return `Background the user saved about themselves (use only when relevant):\n${notes.map(n => "- " + n).join("\n")}\n\n`;
}
function renderNotes() {
  $("noteList").innerHTML = notes.map((note, i) => `<li><span>${escapeHtml(note)}</span><button class="link" data-remove="${i}">Delete</button></li>`).join("") || "<li class='muted'>Nothing saved yet.</li>";
}
$("noteForm").addEventListener("submit", event => {
  event.preventDefault();
  const text = $("noteInput").value.trim();
  if (!text) return;
  notes.push(text);
  $("memoryStatus").textContent = store.set("notes", notes) ? "" : "This browser would not save the note.";
  $("noteInput").value = "";
  renderNotes();
});
$("noteList").addEventListener("click", event => {
  if (event.target.dataset.remove === undefined) return;
  notes.splice(Number(event.target.dataset.remove), 1);
  store.set("notes", notes);
  renderNotes();
});
$("useMemory").checked = store.get("useMemory", true);
$("useMemory").addEventListener("change", () => store.set("useMemory", $("useMemory").checked));
$("exportData").addEventListener("click", () => download(new Blob([JSON.stringify({ notes, plans, chat: conversation }, null, 2)], { type: "application/json" }), "butcherai-backup.json"));
$("importData").addEventListener("change", async event => {
  try {
    const data = JSON.parse(await event.target.files[0].text());
    if (!Array.isArray(data.notes) || !Array.isArray(data.plans)) throw new Error();
    notes = data.notes.filter(n => typeof n === "string");
    plans = data.plans.filter(p => p && typeof p.text === "string" && Array.isArray(p.platforms) && !Number.isNaN(Date.parse(p.when)));
    store.set("notes", notes); store.set("plans", plans);
    renderNotes(); renderPlans();
    $("memoryStatus").textContent = "Backup restored.";
  } catch { $("memoryStatus").textContent = "That file is not a BUTCHERAI backup."; }
  event.target.value = "";
});

/* ---------- Dashboard ---------- */
function renderDashboard() {
  const open = plans.filter(p => !p.done).sort((a, b) => a.when.localeCompare(b.when));
  const stats = [["Chat messages", conversation.length], ["Saved notes", notes.length], ["Posts planned", open.length], ["Posts done", plans.length - open.length]];
  $("statGrid").innerHTML = stats.map(([label, value]) => `<div class="card stat"><b>${value}</b><span>${label}</span></div>`).join("");
  $("nextUp").textContent = open[0] ? `${new Date(open[0].when).toLocaleString()}: ${open[0].text.slice(0, 80)}` : "No posts planned.";
  $("modelState").textContent = connectedProvider ? `${connectedProvider} · ${providerModel}` : "No model connected.";
}

/* ---------- Audio ---------- */
let voiceover = null, recorder = null;
function loadVoices() {
  const voices = window.speechSynthesis?.getVoices() || [];
  $("voiceSelect").innerHTML = voices.map((v, i) => `<option value="${i}">${escapeHtml(v.name)} (${escapeHtml(v.lang)})</option>`).join("") || "<option>Device default</option>";
}
loadVoices();
window.speechSynthesis?.addEventListener("voiceschanged", loadVoices);
action("writeScript", "audioStatus", async () => {
  const topic = $("audioScript").value.trim();
  if (!topic) throw new Error("Type a topic in the script box first.");
  $("audioScript").value = await askModel(memoryContext() + "Write a spoken voiceover script of about 30 seconds. Return only the words to be read.\nTopic: " + topic);
});
$("speakBtn").addEventListener("click", () => {
  if (!window.speechSynthesis) { $("audioStatus").textContent = "This browser cannot read aloud."; return; }
  speechSynthesis.cancel();
  const speech = new SpeechSynthesisUtterance($("audioScript").value);
  speech.voice = speechSynthesis.getVoices()[$("voiceSelect").value] || null;
  speech.rate = Number($("voiceRate").value);
  speechSynthesis.speak(speech);
});
$("stopSpeak").addEventListener("click", () => window.speechSynthesis?.cancel());
$("recordBtn").addEventListener("click", async () => {
  if (recorder?.state === "recording") { recorder.stop(); return; }
  $("recordBtn").disabled = true;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const chunks = [];
    recorder = new MediaRecorder(stream);
    recorder.ondataavailable = e => chunks.push(e.data);
    recorder.onstop = () => {
      stream.getTracks().forEach(t => t.stop());
      voiceover = new Blob(chunks, { type: recorder.mimeType });
      $("recording").src = URL.createObjectURL(voiceover);
      ["recording", "saveRecording"].forEach(id => $(id).classList.remove("hidden"));
      $("recordBtn").textContent = "Record again";
      $("audioStatus").textContent = "Recorded. Video Lab will use it.";
      $("voiceNote").textContent = "Your Audio Lab recording will be added.";
    };
    recorder.start();
    $("recordBtn").textContent = "Stop recording";
    $("audioStatus").textContent = "Recording…";
  } catch { $("audioStatus").textContent = "Microphone not available. Allow it in your browser."; }
  $("recordBtn").disabled = false;
});
$("saveRecording").addEventListener("click", () => download(voiceover, "voiceover." + (voiceover.type.includes("mp4") ? "m4a" : "webm")));

/* ---------- Images ---------- */
let slides = [], generated = null;
action("makeImage", "imageStatus", async () => {
  const prompt = $("imagePrompt").value.trim();
  if (!prompt) throw new Error("Describe the image first.");
  if (connectedProvider !== "openai") { openProviderDialog(); throw new Error("Image generation needs an OpenAI key."); }
  const data = await postJson("/api/ai/image", { prompt, apiKey: providerApiKey, size: $("imageSize").value });
  generated = await (await fetch(data.content)).blob();
  $("imageResult").src = data.content;
  ["imageResult", "imageActions"].forEach(id => $(id).classList.remove("hidden"));
  return "Image ready. Save it, or it is lost when you close the page.";
});
$("saveImage").addEventListener("click", () => download(generated, "butcherai-image.jpg"));
$("imageToVideo").addEventListener("click", async () => {
  slides.push(await createImageBitmap(generated));
  renderSlideCount();
  showPage("video");
});

/* ---------- Video ---------- */
let video = null;
function renderSlideCount() { $("slideCount").textContent = slides.length ? `${slides.length} picture(s) added.` : "No pictures yet. Captions can play on a plain background."; }
$("slideFiles").addEventListener("change", async event => {
  for (const file of event.target.files) {
    try { slides.push(await createImageBitmap(file)); } catch { $("videoStatus").textContent = file.name + " is not a picture this browser can read."; }
  }
  event.target.value = "";
  renderSlideCount();
});
$("clearSlides").addEventListener("click", () => { slides = []; renderSlideCount(); });

function drawSlide(canvas, image, caption) {
  const ctx = canvas.getContext("2d"), { width: w, height: h } = canvas;
  ctx.fillStyle = "#14161b";
  ctx.fillRect(0, 0, w, h);
  if (image) {
    const scale = Math.max(w / image.width, h / image.height);
    ctx.drawImage(image, (w - image.width * scale) / 2, (h - image.height * scale) / 2, image.width * scale, image.height * scale);
  }
  if (!caption) return;
  const size = Math.round(w / 16);
  ctx.font = `700 ${size}px system-ui, sans-serif`;
  ctx.textAlign = "center";
  const lines = [""];
  for (const word of caption.split(/\s+/)) {
    const next = (lines.at(-1) + " " + word).trim();
    if (ctx.measureText(next).width > w * 0.86 && lines.at(-1)) lines.push(word);
    else lines[lines.length - 1] = next;
  }
  const lineHeight = size * 1.3, top = h * 0.78 - lines.length * lineHeight / 2;
  ctx.fillStyle = "rgba(0,0,0,.65)";
  ctx.fillRect(0, top - size * 1.2, w, lines.length * lineHeight + size * 0.8);
  ctx.fillStyle = "#fff";
  lines.forEach((line, i) => ctx.fillText(line, w / 2, top + i * lineHeight, w * 0.94));
}

action("renderVideo", "videoStatus", async () => {
  const canvas = $("videoCanvas");
  const captions = $("captions").value.split("\n").map(s => s.trim()).filter(Boolean);
  const count = Math.max(slides.length, captions.length);
  if (!count) throw new Error("Add pictures or captions first.");
  if (!window.MediaRecorder || !canvas.captureStream) throw new Error("This browser cannot make videos. Try Chrome.");
  [canvas.width, canvas.height] = $("videoFormat").value.split("x").map(Number);
  canvas.classList.remove("hidden");
  const seconds = Number($("slideSeconds").value);
  const stream = canvas.captureStream(30);
  let audioContext, source, total = count * seconds;
  if (voiceover) {
    audioContext = new AudioContext();
    const buffer = await audioContext.decodeAudioData(await voiceover.arrayBuffer());
    const out = audioContext.createMediaStreamDestination();
    source = audioContext.createBufferSource();
    source.buffer = buffer;
    source.connect(out);
    stream.addTrack(out.stream.getAudioTracks()[0]);
    total = Math.max(total, buffer.duration);
  }
  const type = ["video/mp4;codecs=avc1,mp4a", "video/webm;codecs=vp9,opus", "video/webm"].find(t => MediaRecorder.isTypeSupported(t));
  const chunks = [], rec = new MediaRecorder(stream, { mimeType: type });
  rec.ondataavailable = e => chunks.push(e.data);
  const stopped = new Promise(resolve => rec.onstop = resolve);
  drawSlide(canvas, slides[0], captions[0]);
  rec.start();
  source?.start();
  const started = performance.now();
  await new Promise(resolve => {
    const timer = setInterval(() => {
      const elapsed = (performance.now() - started) / 1000;
      const i = Math.min(count - 1, Math.floor(elapsed / (total / count)));
      drawSlide(canvas, slides[i % (slides.length || 1)], captions[i]);
      $("videoStatus").textContent = `Recording ${Math.min(100, Math.round(elapsed / total * 100))}%. Keep this screen open.`;
      if (elapsed >= total) { clearInterval(timer); resolve(); }
    }, 1000 / 30);
  });
  rec.stop();
  await stopped;
  audioContext?.close();
  const ext = type.includes("mp4") ? "mp4" : "webm";
  video = new File(chunks, "butcherai-video." + ext, { type: "video/" + ext });
  $("videoResult").src = URL.createObjectURL(video);
  ["videoResult", "videoActions"].forEach(id => $(id).classList.remove("hidden"));
  canvas.classList.add("hidden");
  return "Video ready.";
});
$("saveVideo").addEventListener("click", () => download(video, video.name));
$("videoToSocial").addEventListener("click", () => { attachment = video; $("attachNote").textContent = "Attached: " + video.name; showPage("social"); });

/* ---------- AI video ---------- */
// The browser calls Google directly: generation takes minutes and the files are too big to relay through Vercel.
const GOOGLE = "https://generativelanguage.googleapis.com/v1beta";
let aiVideo = null;
async function google(path, key, options = {}) {
  const response = await fetch(GOOGLE + path, { ...options, headers: { "x-goog-api-key": key, ...options.headers } });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error?.message || `Google request failed (${response.status}).`);
  }
  return response;
}
action("aiMake", "aiStatus", async () => {
  const prompt = $("aiPrompt").value.trim(), key = $("aiKey").value.trim() || providerCredentials.google?.apiKey;
  const resolution = $("aiResolution").value;
  if (!prompt) throw new Error("Describe the video first.");
  if (!key) throw new Error("Paste your Google AI Studio key.");
  if (!confirm(`Google will charge your account for this ${resolution} video. Continue?`)) return "";
  $("aiStatus").textContent = "Generating. This can take a few minutes; keep this screen open.";
  const result = await (await google("/interactions", key, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: "gemini-omni-1.1-flash", input: prompt, response_format: { type: "video", aspect_ratio: $("aiAspect").value, resolution, delivery: "uri" } })
  })).json();
  const output = (result.steps || []).flatMap(step => step.content || []).find(part => part.type === "video");
  if (!output) throw new Error("Google returned no video. The prompt may have been blocked.");
  let blob;
  if (output.data) {
    blob = await (await fetch("data:video/mp4;base64," + output.data)).blob();
  } else {
    const id = output.uri?.match(/files\/([^:/?]+)/)?.[1];
    if (!id) throw new Error("Google returned a video link this app does not understand.");
    for (let attempt = 0; ; attempt++) {
      const { state } = await (await google("/files/" + id, key)).json();
      if (state === "ACTIVE") break;
      if (state === "FAILED" || attempt >= 120) throw new Error("Google could not finish the video.");
      await new Promise(resolve => setTimeout(resolve, 5000));
    }
    blob = await (await google(`/files/${id}:download?alt=media`, key)).blob();
  }
  aiVideo = new File([blob], "butcherai-ai-video.mp4", { type: "video/mp4" });
  $("aiResult").src = URL.createObjectURL(aiVideo);
  ["aiResult", "aiActions"].forEach(element => $(element).classList.remove("hidden"));
  return "Video ready. Download it now, or it is lost when you close the page.";
});
$("aiSave").addEventListener("click", () => download(aiVideo, aiVideo.name));
$("aiToSocial").addEventListener("click", () => { attachment = aiVideo; $("attachNote").textContent = "Attached: " + aiVideo.name; showPage("social"); });

/* ---------- Connectors (social) ---------- */
const platforms = {
  x: { name: "X", limit: 280, url: t => "https://x.com/intent/post?text=" + encodeURIComponent(t) },
  whatsapp: { name: "WhatsApp", limit: 4096, url: t => "https://wa.me/?text=" + encodeURIComponent(t) },
  telegram: { name: "Telegram", limit: 4096, url: t => "https://t.me/share/url?url=&text=" + encodeURIComponent(t) },
  instagram: { name: "Instagram", limit: 2200, url: () => "https://www.instagram.com/" },
  tiktok: { name: "TikTok", limit: 2200, url: () => "https://www.tiktok.com/upload" },
  youtube: { name: "YouTube", limit: 5000, url: () => "https://studio.youtube.com/" },
  facebook: { name: "Facebook", limit: 63206, url: () => "https://www.facebook.com/" },
  linkedin: { name: "LinkedIn", limit: 3000, url: () => "https://www.linkedin.com/feed/" }
};
let attachment = null, plans = store.get("plans", []);
$("platformPicks").innerHTML = Object.entries(platforms).map(([id, p]) => `<button type="button" class="chip" data-platform="${id}" aria-pressed="${id === "x" || id === "whatsapp"}">${p.name}</button>`).join("");
const picked = () => [...document.querySelectorAll('[data-platform][aria-pressed="true"]')].map(b => b.dataset.platform);

function renderVariants() {
  const kept = Object.fromEntries([...document.querySelectorAll("[data-variant]")].filter(a => a.dataset.edited).map(a => [a.dataset.variant, a.value]));
  $("variants").innerHTML = picked().map(id => `<div class="card"><div class="row between"><b>${platforms[id].name}</b><small data-count="${id}"></small></div><textarea data-variant="${id}" aria-label="${platforms[id].name} text"></textarea><div class="row"><button type="button" class="btn" data-post="${id}">Copy and open</button></div></div>`).join("");
  document.querySelectorAll("[data-variant]").forEach(area => {
    const id = area.dataset.variant;
    area.value = kept[id] ?? $("postText").value;
    if (id in kept) area.dataset.edited = "1";
    countChars(area);
  });
}
function countChars(area) {
  const id = area.dataset.variant, counter = document.querySelector(`[data-count="${id}"]`);
  counter.textContent = `${area.value.length} / ${platforms[id].limit}`;
  counter.classList.toggle("over", area.value.length > platforms[id].limit);
}
$("platformPicks").addEventListener("click", event => {
  const chip = event.target.closest("[data-platform]");
  if (!chip) return;
  chip.setAttribute("aria-pressed", String(chip.getAttribute("aria-pressed") !== "true"));
  renderVariants();
});
$("postText").addEventListener("input", renderVariants);
$("variants").addEventListener("input", event => { event.target.dataset.edited = "1"; countChars(event.target); });
$("variants").addEventListener("click", async event => {
  const id = event.target.dataset.post;
  if (!id) return;
  const text = document.querySelector(`[data-variant="${id}"]`).value;
  // Open first: phones block a new tab that follows a wait.
  window.open(platforms[id].url(text), "_blank", "noopener");
  try { await navigator.clipboard.writeText(text); $("socialStatus").textContent = "Text copied. Paste it if the app did not fill it in."; }
  catch { $("socialStatus").textContent = "Could not copy. Select the text and copy it yourself."; }
});
action("adaptBtn", "socialStatus", async () => {
  const text = $("postText").value.trim(), ids = picked();
  if (!text || !ids.length) throw new Error("Write a post and pick at least one platform.");
  const raw = await askModel(`${memoryContext()}Rewrite this post for each platform in its usual style, within its character limit, without inventing facts. Return only JSON whose keys are exactly: ${ids.map(id => `${id} (max ${platforms[id].limit})`).join(", ")}.\n\nPost:\n${text}`);
  let result;
  try { result = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)); }
  catch { throw new Error("The model did not return usable text. Try again."); }
  document.querySelectorAll("[data-variant]").forEach(area => {
    if (typeof result[area.dataset.variant] !== "string") return;
    area.value = result[area.dataset.variant];
    area.dataset.edited = "1";
    countChars(area);
  });
  return "Adapted. Read each one before posting.";
});
$("attachFile").addEventListener("change", event => { attachment = event.target.files[0] || null; $("attachNote").textContent = attachment ? "Attached: " + attachment.name : ""; });
$("shareBtn").addEventListener("click", async () => {
  const data = { text: $("postText").value };
  if (attachment) data.files = [attachment];
  if (!navigator.share || (attachment && !navigator.canShare?.(data))) { $("socialStatus").textContent = "Sharing is not supported here. Use Copy and open."; return; }
  try { await navigator.share(data); } catch (error) { if (error.name !== "AbortError") $("socialStatus").textContent = "Share failed: " + error.message; }
});

function calendarFile(plan) {
  const stamp = date => date.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const clean = s => s.replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/[,;]/g, "\\$&");
  const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//BUTCHERAI//EN", "BEGIN:VEVENT", `UID:${plan.id}@butcherai`, `DTSTAMP:${stamp(new Date())}`, `DTSTART:${stamp(new Date(plan.when))}`, "DURATION:PT15M", `SUMMARY:${clean("Post to " + plan.platforms.map(id => platforms[id]?.name || id).join(", "))}`, `DESCRIPTION:${clean(plan.text)}`, "BEGIN:VALARM", "TRIGGER:PT0M", "ACTION:DISPLAY", "DESCRIPTION:Time to post", "END:VALARM", "END:VEVENT", "END:VCALENDAR"].join("\r\n");
  download(new Blob([ics], { type: "text/calendar" }), "butcherai-post.ics");
}
function renderPlans() {
  $("planList").innerHTML = [...plans].sort((a, b) => a.when.localeCompare(b.when)).map(p => `<li class="${p.done ? "done" : ""}"><span><small>${escapeHtml(new Date(p.when).toLocaleString())} · ${escapeHtml(p.platforms.join(", "))}</small><br>${escapeHtml(p.text)}</span><span class="row"><button class="link" data-act="load" data-id="${escapeHtml(p.id)}">Edit copy</button><button class="link" data-act="ics" data-id="${escapeHtml(p.id)}">Reminder</button><button class="link" data-act="done" data-id="${escapeHtml(p.id)}">${p.done ? "Undo" : "Posted"}</button><button class="link" data-act="del" data-id="${escapeHtml(p.id)}">Delete</button></span></li>`).join("") || "<li class='muted'>Nothing planned.</li>";
}
$("planBtn").addEventListener("click", () => {
  const text = $("postText").value.trim(), when = $("postWhen").value, ids = picked();
  if (!text || !when || !ids.length) { $("socialStatus").textContent = "Add text, a platform and a date and time."; return; }
  const plan = { id: String(Date.now()), text, when: new Date(when).toISOString(), platforms: ids, done: false };
  plans.push(plan);
  const saved = store.set("plans", plans);
  renderPlans();
  calendarFile(plan);
  $("socialStatus").textContent = saved ? "Saved. Open the downloaded file to add the reminder to your calendar." : "Reminder downloaded, but this browser would not save the plan.";
});
$("planList").addEventListener("click", event => {
  const { act, id } = event.target.dataset, plan = plans.find(p => p.id === id);
  if (!plan) return;
  if (act === "ics") return calendarFile(plan);
  if (act === "load") { $("postText").value = plan.text; renderVariants(); $("postText").focus(); return; }
  if (act === "done") plan.done = !plan.done;
  if (act === "del") plans = plans.filter(p => p !== plan);
  store.set("plans", plans);
  renderPlans();
});
action("trendBtn", "trendStatus", async () => {
  const key = $("ytKey").value.trim();
  if (!key) throw new Error("Paste a YouTube Data API key.");
  const query = new URLSearchParams({ part: "snippet", chart: "mostPopular", maxResults: "10", regionCode: $("ytRegion").value, key });
  const response = await fetch("https://www.googleapis.com/youtube/v3/videos?" + query);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || "YouTube request failed.");
  $("trendList").innerHTML = data.items.map(v => `<li><a href="https://youtu.be/${encodeURIComponent(v.id)}" target="_blank" rel="noopener noreferrer">${escapeHtml(v.snippet.title)}</a></li>`).join("");
});

renderNotes(); renderVariants(); renderPlans(); renderSlideCount();
