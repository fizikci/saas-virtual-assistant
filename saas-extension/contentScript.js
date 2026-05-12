const STORAGE_KEY = "agenticOverlayMessages";
const ROOT_ID = "saas-agentic-overlay-root";

let isRecording = false;
let mediaRecorder = null;
let audioChunks = [];

if (!document.getElementById(ROOT_ID)) {
  injectOverlay();
}

async function injectOverlay() {
  const cfgRes = await fetch(chrome.runtime.getURL("config/config.json"));
  const cfg = cfgRes.ok ? await cfgRes.json() : {};
  const assistantName = cfg.saas_name ? `${cfg.saas_name} AI` : "Virtual Assistant";
  const assistantSubtitle = cfg.assistant_subtitle ?? "Virtual Assistant";
  const welcomePrompt = cfg.welcome_prompt ?? "Please introduce yourself briefly and ask how you can help."

  const host = document.createElement("div");
  host.id = ROOT_ID;
  host.style.all = "initial";
  document.documentElement.appendChild(host);

  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = getMarkup(chrome.runtime.getURL("assets/toggle-btn.png"), assistantName, assistantSubtitle);

  const state = {
    open: false,
    messages: await loadMessages(),
    rawMessages: [],
    sessionStarting: false,
  };

  const toggleButton = shadow.querySelector("#toggle");
  const minimizeButton = shadow.querySelector("#minimize");
  const drawer = shadow.querySelector("#drawer");
  const sendButton = shadow.querySelector("#send");
  const input = shadow.querySelector("#prompt");
  const list = shadow.querySelector("#messages");
  const clearButton = shadow.querySelector("#clear");
  const micButton = shadow.querySelector("#mic");

  renderMessages(list, state.messages, assistantName);

  function startSessionIfNeeded() {
    if (state.sessionStarting || state.messages.length > 0) return;

    state.sessionStarting = true;

    const loadingMessageId = crypto.randomUUID();
    state.messages.push({
      id: loadingMessageId,
      timestamp: Date.now(),
      role: "assistant",
      type: "loading",
      text: "Initializing...",
    });

    renderMessages(list, state.messages, assistantName);

    chrome.runtime
      .sendMessage({
        type: "AI_PROCESS",
        prompt:
          `This is a hidden automated message: The conversation just started. ${welcomePrompt}`,
        messages: [],
        pageUrl: window.location.href,
      })
      .then(async (response) => {
        state.messages = state.messages.filter((m) => m.id !== loadingMessageId);
        state.sessionStarting = false;
        await handleAssistantResponse(response, state, list, assistantName);
      })
      .catch((error) => {
        state.messages = state.messages.filter((m) => m.id !== loadingMessageId);
        state.sessionStarting = false;

        pushMessage(state, {
          role: "assistant",
          type: "text",
          text: `Error: ${error.message}`,
        });

        renderMessages(list, state.messages, assistantName);
      });
  }

  toggleButton.addEventListener("click", () => {
    state.open = !state.open;
    drawer.classList.toggle("open", state.open);

    if (state.open) {
      startSessionIfNeeded();
    }
  });

  minimizeButton.addEventListener("click", () => {
    state.open = false;
    drawer.classList.remove("open");
  });

  clearButton.addEventListener("click", async () => {
    state.messages = [];
    state.rawMessages = [];
    state.sessionStarting = false;

    await saveMessages(state.messages);

    renderMessages(list, state.messages, assistantName);

    state.open = false;
    drawer.classList.remove("open");
  });

  input.addEventListener("keydown", async (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      await handleSend(state, input, list, assistantName);
    }
  });

  sendButton.addEventListener("click", async () => {
    await handleSend(state, input, list, assistantName);
  });

  micButton.addEventListener("click", () => handleMicClick(input, micButton));

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === "THINKING_UPDATE") {
      const loadingMsg = state.messages.find((m) => m.type === "loading");
      if (loadingMsg) {
        if (!Array.isArray(loadingMsg.lines)) loadingMsg.lines = [];
        loadingMsg.lines.push(msg.text);
        renderMessages(list, state.messages, assistantName);
      }
    }
  });
}

async function handleSend(state, input, list, assistantName = "AI") {
  const text = input.value.trim();

  if (!text) return;

  input.value = "";

  pushMessage(state, {
    role: "user",
    type: "text",
    text,
  });

  const loadingMessageId = crypto.randomUUID();

  state.messages.push({
    id: loadingMessageId,
    timestamp: Date.now(),
    role: "assistant",
    type: "loading",
    text: "Thinking...",
  });

  renderMessages(list, state.messages, assistantName);

  const persistentMessages = state.messages.filter((m) => m.type !== "loading");
  await saveMessages(persistentMessages);

  const response = await chrome.runtime.sendMessage({
    type: "AI_PROCESS",
    prompt: text,
    messages: state.messages,
    rawMessages: state.rawMessages,
    pageUrl: window.location.href,
  });

  state.messages = state.messages.filter((m) => m.id !== loadingMessageId);

  await handleAssistantResponse(response, state, list, assistantName);
}

async function handleAssistantResponse(response, state, list, assistantName = "AI") {
  if (!response) {
    pushMessage(state, {
      role: "assistant",
      type: "text",
      text: "No response from background worker.",
    });

    renderMessages(list, state.messages, assistantName);
    await saveMessages(state.messages);
    return;
  }

  if (response.type === "navigation") {
    const target = new URL(response.path, window.location.origin).toString();

    await chrome.runtime.sendMessage({
      type: "NAVIGATE",
      absoluteUrl: target,
    });

    pushMessage(state, {
      role: "assistant",
      type: "text",
      text: response.text,
    });

    renderMessages(list, state.messages, assistantName);
    await saveMessages(state.messages);
    return;
  }

  if (response.type === "tool_result") {
    const content = response.result?.ok
      ? `Tool ${response.toolName} succeeded (status ${response.result.status})`
      : `Tool ${response.toolName} failed (status ${response.result.status ?? "n/a"}).`;

    pushMessage(state, {
      role: "assistant",
      type: "text",
      text: content,
    });

    if (response.result?.redirectTo) {
      const target = new URL(response.result.redirectTo, window.location.origin).toString();

      await chrome.runtime.sendMessage({
        type: "NAVIGATE",
        absoluteUrl: target,
      });
    }

    renderMessages(list, state.messages, assistantName);
    await saveMessages(state.messages);
    return;
  }

  if (response.rawMessages) {
    state.rawMessages = response.rawMessages;
  }

  pushMessage(state, {
    role: "assistant",
    type: "text",
    text: response.text || "No message",
  });

  renderMessages(list, state.messages, assistantName);
  await saveMessages(state.messages);
}

function pushMessage(state, message) {
  state.messages.push({
    id: crypto.randomUUID(),
    timestamp: Date.now(),
    ...message,
  });
}

function renderMessages(list, messages, assistantName = "AI") {
  list.innerHTML = "";

  for (const message of messages) {
    const item = document.createElement("div");
    item.className = `message ${message.role}`;

    if (message.type === "loading") {
      item.classList.add("loading-indicator");
    }

    if (message.role === "assistant") {
      const label = document.createElement("div");
      label.className = "assistant-label";

      const name = document.createElement("span");
      name.textContent = assistantName;

      label.appendChild(name);
      item.appendChild(label);
    }

    const text = document.createElement("div");
    text.className = "bubble";

    if (message.type === "loading") {
      const lines = Array.isArray(message.lines) ? message.lines : [];
      const lineHtml = lines
        .map((l) => `<div class="progress-line">${l}</div>`)
        .join("");
      text.innerHTML = `${lineHtml}<div class="typing-dots"><span class="typing-dot"></span><span class="typing-dot"></span><span class="typing-dot"></span></div>`;
    } else if (message.role === "assistant" && message.type === "text") {
      text.innerHTML = marked.parse(message.text || "", { breaks: true });
    } else {
      text.textContent = message.text;
    }

    item.appendChild(text);
    list.appendChild(item);
  }

  list.scrollTop = list.scrollHeight;
}

async function loadMessages() {
  const result = await chrome.storage.local.get(STORAGE_KEY);
  return result[STORAGE_KEY] || [];
}

async function saveMessages(messages) {
  await chrome.storage.local.set({
    [STORAGE_KEY]: messages,
  });
}

function handleMicClick(input, micButton) {
  if (isRecording) {
    stopRecording(micButton);
  } else {
    startRecording(input, micButton);
  }
}

async function startRecording(input, micButton) {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        sampleRate: 16000,
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
      },
    });

    mediaRecorder = new MediaRecorder(stream, { mimeType: "audio/webm;codecs=opus" });
    audioChunks = [];

    mediaRecorder.ondataavailable = (event) => {
      if (event.data.size > 0) audioChunks.push(event.data);
    };

    mediaRecorder.onstop = () => {
      const audioBlob = new Blob(audioChunks, { type: "audio/webm" });
      transcribeAudio(audioBlob, input);
      stream.getTracks().forEach((track) => track.stop());
    };

    mediaRecorder.start();
    isRecording = true;
    micButton.classList.add("recording");
  } catch (error) {
    console.error("Error starting recording:", error);
  }
}

function stopRecording(micButton) {
  if (mediaRecorder && isRecording) {
    mediaRecorder.stop();
    isRecording = false;
    micButton.classList.remove("recording");
  }
}

async function transcribeAudio(audioBlob, input) {
  try {
    const arrayBuffer = await audioBlob.arrayBuffer();
    const response = await chrome.runtime.sendMessage({
      type: "TRANSCRIBE_AUDIO",
      audioData: Array.from(new Uint8Array(arrayBuffer)),
      mimeType: audioBlob.type,
    });
    if (response?.text) {
      input.value = response.text;
      input.dispatchEvent(new Event("input"));
    }
  } catch (error) {
    console.error("Error transcribing audio:", error);
  }
}

function getMarkup(toggleImgUrl, assistantName = "AI", assistantSubtitle = "Virtual Assistant") {
  return `
<style>
  :host { all: initial; }

  * {
    box-sizing: border-box;
    font-family: "Segoe UI", Tahoma, Geneva, Verdana, sans-serif;
  }

  #toggle {
    position: fixed;
    right: 24px;
    bottom: 24px;
    z-index: 2147483646;
    width: 56px;
    height: 56px;
    border: 0;
    padding: 0;
    background: #14140f;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 50%;
    box-shadow: 0 4px 16px #beff50;
    transition: transform 0.2s, box-shadow 0.2s;
  }

  #toggle:hover {
    transform: scale(1.07);
    box-shadow: 0 6px 22px #beff50;
  }

  #toggle img {
    width: 32px;
    height: 32px;
    border-radius: 50%;
    object-fit: cover;
  }

  #drawer {
    position: fixed;
    right: 24px;
    bottom: 92px;
    width: 380px;
    max-width: calc(100vw - 40px);
    max-height: calc(100vh - 110px);
    background: #ffffff;
    display: none;
    flex-direction: column;
    border-radius: 14px;
    overflow: hidden;
    z-index: 2147483646;
    box-shadow: 0 8px 40px rgba(0,0,0,0.18), 0 2px 8px rgba(0,0,0,0.08);
  }

  #drawer.open {
    display: flex;
  }

  #header {
    background: #14140f;
    color: #ffffff;
    padding: 0 14px;
    height: 60px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-shrink: 0;
    gap: 12px;
  }

  #header-left {
    display: flex;
    align-items: center;
    gap: 10px;
    flex: 1;
    min-width: 0;
  }

  .hdr-logo {
    width: 34px;
    height: 34px;
    border-radius: 8px;
    object-fit: cover;
    flex-shrink: 0;
  }

  .hdr-title {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .hdr-name {
    font-size: 14px;
    font-weight: 700;
    line-height: 1.25;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .hdr-subtitle {
    font-size: 11px;
    opacity: 0.75;
    line-height: 1.2;
  }

  #header-right {
    display: flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
  }

  #minimize,
  #clear {
    border: 0;
    background: transparent;
    color: #ffffff;
    cursor: pointer;
    width: 34px;
    height: 34px;
    padding: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 8px;
    transition: background 0.15s;
  }

  #minimize:hover,
  #clear:hover {
    background: rgba(255,255,255,0.15);
  }

  #messages {
    flex: 1;
    padding: 16px 12px;
    overflow-y: auto;
    background: #fafaf5;
    display: flex;
    flex-direction: column;
    gap: 12px;
    scrollbar-width: thin;
    scrollbar-color: rgba(0,0,0,0.15) transparent;
    min-height: 420px;
  }

  #messages::-webkit-scrollbar { width: 4px; }
  #messages::-webkit-scrollbar-thumb { background: rgba(0,0,0,0.15); border-radius: 4px; }
  #messages::-webkit-scrollbar-track { background: transparent; }

  .message { word-break: break-word; }

  .assistant-label {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    font-weight: 600;
    color: #4a5568;
    margin-bottom: 5px;
  }

  .assistant-badge {
    background: #14140f;
    color: #ffffff;
    border-radius: 50%;
    font-size: 10px;
    font-weight: 900;
    width: 22px;
    height: 22px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .bubble {
    display: inline-block;
    width: 100%;
    background: #ffffff;
    border-radius: 0 12px 12px 12px;
    padding: 10px 14px;
    font-size: 13.5px;
    line-height: 1.5;
    color: #1a202c;
    box-shadow: 0 1px 3px rgba(0,0,0,0.07);
  }

  .message.user .bubble {
    background: #14140f;
    color: #ffffff;
    border-radius: 12px 0 12px 12px;
    margin-left: auto;
    width: auto;
    max-width: 88%;
  }

  .message.user .bubble a { color: #bfdbfe; }

  .message.user { text-align: right; }

  .loading-indicator .bubble {
    display: flex;
    flex-direction: column;
    padding: 10px 14px;
    width: fit-content;
    min-width: 60px;
  }

  .progress-line {
    font-size: 12px;
    color: #64748b;
    line-height: 1.5;
    padding: 1px 0;
  }

  .typing-dots {
    display: flex;
    align-items: center;
    gap: 5px;
    margin-top: 4px;
  }

  .typing-dot {
    width: 7px;
    height: 7px;
    background: #14140f;
    border-radius: 50%;
    opacity: 0.35;
    animation: typing-bounce 1.2s infinite ease-in-out;
  }

  .typing-dot:nth-child(1) { animation-delay: 0s; }
  .typing-dot:nth-child(2) { animation-delay: 0.2s; }
  .typing-dot:nth-child(3) { animation-delay: 0.4s; }

  @keyframes typing-bounce {
    0%, 80%, 100% { transform: translateY(0); opacity: 0.35; }
    40% { transform: translateY(-6px); opacity: 1; }
  }

  .bubble > *:first-child { margin-top: 0; }
  .bubble > *:last-child { margin-bottom: 0; }
  .bubble p { margin: 0 0 6px 0; font-size: 13.5px; line-height: 1.5; font-weight: 400; }
  .bubble h1, .bubble h2, .bubble h3,
  .bubble h4, .bubble h5, .bubble h6 { margin: 8px 0 4px; font-weight: 700; line-height: 1.25; }
  .bubble h1 { font-size: 16px; }
  .bubble h2 { font-size: 15px; }
  .bubble h3, .bubble h4, .bubble h5, .bubble h6 { font-size: 14px; }
  .bubble ul, .bubble ol { margin: 4px 0; padding-left: 18px; }
  .bubble li { margin: 2px 0; }
  .bubble a { color: #0057d9; text-decoration: underline; }
  .bubble code { background: #f1f3f5; border-radius: 4px; padding: 1px 5px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; }
  .bubble pre { background: #0f172a; color: #e2e8f0; padding: 10px; border-radius: 8px; overflow-x: auto; margin: 6px 0; }
  .bubble pre code { background: transparent; color: inherit; padding: 0; font-size: 12px; }
  .bubble blockquote { border-left: 3px solid #cbd5e1; margin: 6px 0; padding: 2px 10px; color: #64748b; }
  .bubble hr { border: 0; border-top: 1px solid #e7edf5; margin: 8px 0; }
  .bubble strong { font-weight: 700; }
  .bubble em { font-style: italic; }

  #composer {
    background: #ffffff;
    border-top: 1px solid #e8eaed;
    padding: 10px 12px;
    display: flex;
    align-items: flex-end;
    gap: 8px;
    flex-shrink: 0;
  }

  #prompt-wrap {
    flex: 1;
    position: relative;
    display: flex;
    align-items: flex-end;
  }

  #prompt {
    flex: 1;
    border: 1.5px solid #e0e3e8;
    border-radius: 22px;
    padding: 8px 40px 8px 14px;
    resize: none;
    min-height: 38px;
    max-height: 100px;
    background: #f7f8fa;
    outline: none;
    font-size: 13.5px;
    line-height: 1.45;
    color: #1a202c;
    transition: border-color 0.15s, background 0.15s;
    width: 100%;
  }

  #prompt:focus {
    border-color: #14140f;
    background: #ffffff;
  }

  #prompt::placeholder { color: #a0aab4; }

  #send {
    width: 38px;
    height: 38px;
    flex-shrink: 0;
    border: 0;
    border-radius: 50%;
    background: #14140f;
    color: #ffffff;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: background 0.15s, transform 0.1s;
  }

  #send:hover {
    background: #0261c4;
    transform: scale(1.07);
  }

  #mic {
    position: absolute;
    right: 5px;
    bottom: 4px;
    width: 30px;
    height: 30px;
    flex-shrink: 0;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: #a0aab4;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: color 0.15s, background 0.15s;
  }

  #mic:hover {
    color: #14140f;
    background: #f0f0f0;
  }

  #mic.recording {
    color: #ffffff;
    background: #e53e3e;
    animation: mic-pulse 1s infinite ease-in-out;
  }

  @keyframes mic-pulse {
    0%, 100% { box-shadow: 0 0 0 0 rgba(229,62,62,0.4); }
    50% { box-shadow: 0 0 0 6px rgba(229,62,62,0); }
  }
</style>

<button id="toggle" type="button">
  <img src="${toggleImgUrl}" alt="Open Virtual Assistant" />
</button>

<section id="drawer" aria-live="polite" aria-label="Virtual Assistant">
  <div id="header">
    <div id="header-left">
      <img class="hdr-logo" src="${toggleImgUrl}" alt="" />
      <div class="hdr-title">
        <span class="hdr-name">${assistantName}</span>
        <span class="hdr-subtitle">${assistantSubtitle}</span>
      </div>
    </div>
    <div id="header-right">
      <button id="clear" type="button" title="Clear conversation">
        <svg xmlns="http://www.w3.org/2000/svg" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M9 6V4h6v2"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>
      </button>
      <button id="minimize" type="button" title="Close">
        <svg xmlns="http://www.w3.org/2000/svg" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button>
    </div>
  </div>

  <div id="messages"></div>

  <div id="composer">
    <div id="prompt-wrap">
      <textarea id="prompt" rows="1" placeholder="Type your message..."></textarea>
      <button id="mic" type="button" aria-label="Voice input">
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M12 14c1.66 0 2.99-1.34 2.99-3L15 5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3zm5.3-3c0 3-2.54 5.1-5.3 5.1S6.7 14 6.7 11H5c0 3.41 2.72 6.23 6 6.72V21h2v-3.28c3.28-.48 6-3.3 6-6.72h-1.7z"/></svg>
      </button>
    </div>
    <button id="send" type="button" aria-label="Send">
      <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/></svg>
    </button>
  </div>
</section>
`;
}