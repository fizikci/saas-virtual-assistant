import * as saas from "./saas.js";

function isLlmEnabled(llmConfig) {
  return Boolean(
    llmConfig &&
      llmConfig.enabled === true &&
      llmConfig.baseUrl &&
      llmConfig.model &&
      llmConfig.apiKey
  );
}

function normalizeOpenAIResponse(result) {
  console.log("background: normalizeOpenAIResponse", result);

  const normalized = {
    functionCalls: [],
    content: "",
    assistantMessage: null,
  };

  const choice = result.choices && result.choices[0];

  if (!choice || !choice.message) {
    return normalized;
  }

  const msg = choice.message;

  // Build a clean assistant message for re-submission.
  // OpenAI rejects tool_calls: null.
  // annotations / refusal should not be passed back.
  const cleanMsg = {
    role: msg.role,
    content: msg.content ?? null,
  };

  if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
    cleanMsg.tool_calls = msg.tool_calls;
  }

  normalized.assistantMessage = cleanMsg;
  normalized.content = msg.content || "";

  if (Array.isArray(msg.tool_calls)) {
    for (const tc of msg.tool_calls) {
      let args = {};
      const rawArgs = tc.function && tc.function.arguments;

      try {
        args =
          typeof rawArgs === "string"
            ? JSON.parse(rawArgs)
            : rawArgs || {};
      } catch {
        args = rawArgs;
      }

      normalized.functionCalls.push({
        id: tc.id,
        name: tc.function && tc.function.name,
        arguments: args,
      });
    }
  }

  return normalized;
}

async function callOpenAI(openAIMessages, tools, llmConfig) {
  console.log("background: callOpenAI", {
    model: llmConfig.model,
    messageCount: openAIMessages.length,
    tools: tools.map((t) => t.name),
  });

  let openAITools = tools.map((t) => {
    let properties = {};

    if (t.exampleRequest) {
      for (const k of Object.keys(t.exampleRequest)) {
        properties[k] = { type: typeof t.exampleRequest[k] };
      }
    } else if (t.argsSchema) {
      for (const k of Object.keys(t.argsSchema)) {
        const v = t.argsSchema[k];
        properties[k] = typeof v === "object" ? v : { type: v };
      }
    }

    return {
      type: "function",
      function: {
        name: t.name,
        description: t.description || `Call ${t.method} on ${t.url}`,
        parameters: {
          type: "object",
          properties,
        },
      },
    };
  });

  const requestBody = {
    model: llmConfig.model,
    messages: openAIMessages,
    ...(openAITools.length > 0 && {
      tools: openAITools,
      parallel_tool_calls: false,
    }),
  };

  const response = await fetch(llmConfig.baseUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${llmConfig.apiKey}`,
    },
    body: JSON.stringify(requestBody),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`LLM request failed: ${response.status} - ${errorText}`);
  }

  const result = await response.json();
  console.log("background: callOpenAI response", result);

  return normalizeOpenAIResponse(result);
}

async function resumeLoop(
  openAIMessages,
  tools,
  llmConfig,
  pageOrigin,
  senderTabId,
  sendResponse
) {
  console.log("background: resumeLoop start", {
    pageOrigin,
    messageCount: openAIMessages.length,
  });

  try {
    let loopCount = 0;

    while (loopCount++ < 5) {
      const normalizedResponse = await callOpenAI(openAIMessages, tools, llmConfig);

      if (normalizedResponse.assistantMessage) {
        openAIMessages.push(normalizedResponse.assistantMessage);
      }

      if (
        normalizedResponse.functionCalls &&
        normalizedResponse.functionCalls.length > 0
      ) {
        for (const toolCall of normalizedResponse.functionCalls) {
          const toolName = toolCall.name;
          const args = toolCall.arguments;

          const tool = tools.find((t) => t.name === toolName);

          if (!tool) {
            console.warn("background: tool not found", toolName);
            openAIMessages.push({
              role: "tool",
              tool_call_id: toolCall.id,
              content: `Error: Tool ${toolName} not found.`,
            });
            continue;
          }

          const method = (tool.method || "GET").toUpperCase();
          let result;

          if (method === "WORKFLOW") {
            console.log("background: executeWorkflow", { toolName, args });

            const wf = saas.workflows[tool.name];

            const onProgress = senderTabId
              ? (text) =>
                  chrome.tabs.sendMessage(senderTabId, {
                    type: "THINKING_UPDATE",
                    text,
                  }).catch(() => {})
              : () => {};

            const toolOrigin = pageOrigin;

            result = await wf.executeWorkflow(args, toolOrigin, onProgress);

            console.log("background: executeWorkflow result", {
              toolName,
              result,
            });
          } else {
            result = { error: "Unknown tool execution method" };
          }

          const resultStr = JSON.stringify(result).slice(0, 5000);

          openAIMessages.push({
            role: "tool",
            tool_call_id: toolCall.id,
            content: resultStr,
          });
        }

        continue;
      }

      sendResponse({
        type: "assistant",
        text: normalizedResponse.content || "Done.",
        rawMessages: openAIMessages,
      });

      return;
    }

    sendResponse({
      type: "assistant",
      text: "Error: Too many tool calls.",
    });
  } catch (error) {
    console.error("background: resumeLoop error", error);
    sendResponse({
      type: "assistant",
      text: `Error: ${error.message}`,
    });
  }
}

async function handleAudioTranscription(audioData, mimeType, sendResponse) {
  try {
    const config = await saas.getConfig();
    const apiKey = config?.llm?.apiKey;

    if (!apiKey) {
      sendResponse({ text: null, error: "API key not configured" });
      return;
    }

    const audioBlob = new Blob([new Uint8Array(audioData)], { type: mimeType });
    const formData = new FormData();
    formData.append("file", audioBlob, "audio.webm");
    formData.append("model", "whisper-1");

    const response = await fetch("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` },
      body: formData,
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Whisper API error: ${response.status} - ${errorText}`);
    }

    const result = await response.json();
    sendResponse({ text: result.text });
  } catch (error) {
    console.error("background: handleAudioTranscription error", error);
    sendResponse({ text: null, error: error.message });
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    if (message.type === "TRANSCRIBE_AUDIO") {
      await handleAudioTranscription(message.audioData, message.mimeType, sendResponse);
      return;
    }

    if (message.type === "AI_PROCESS") {
      console.log("background: AI_PROCESS received", {
        pageUrl: message.pageUrl,
        messageCount: message.messages?.length,
      });

      const config = await saas.getConfig();
      const tools = saas.getTools();
      const llmConfig = config?.llm;

      const pageUrl = message.pageUrl || sender.tab?.url || (() => { throw new Error("Could not determine page URL."); })();
      let pageOrigin = new URL(pageUrl).origin;

      if (!isLlmEnabled(llmConfig)) {
        sendResponse({
          type: "assistant",
          text: "LLM is not enabled in config/config.json.",
        });
        return;
      }

      const senderTabId = sender.tab?.id;
      const currUserContext = await saas.fetchUserContext(pageOrigin);

      const systemPrompt = saas.getSystemPrompt(config, currUserContext);

      let openAIMessages;

      if (
        message.rawMessages &&
        Array.isArray(message.rawMessages) &&
        message.rawMessages.length > 0
      ) {
        // Reuse the full OpenAI message history, including tool_call/tool result turns,
        // and append the new user message so the LLM retains complete context.
        openAIMessages = [
          ...message.rawMessages,
          { role: "user", content: String(message.prompt) },
        ];
      } else {
        openAIMessages = [{ role: "system", content: systemPrompt }];

        for (const m of message.messages || []) {
          if (m.type === "loading" || m.type === "confirmation") continue;

          if (m.role === "user") {
            openAIMessages.push({ role: "user", content: String(m.text) });
          } else if (m.role === "assistant" && m.type === "text") {
            openAIMessages.push({ role: "assistant", content: String(m.text) });
          }
        }

        openAIMessages.push({ role: "user", content: String(message.prompt) });
      }

      await resumeLoop(
        openAIMessages,
        tools,
        llmConfig,
        pageOrigin,
        senderTabId,
        sendResponse
      );

      return;
    }

    if (message.type === "NAVIGATE") {
      console.log("background: NAVIGATE", { url: message.absoluteUrl });

      const currentTabId = sender.tab?.id;

      if (typeof currentTabId !== "number") {
        sendResponse({
          type: "assistant",
          text: "Could not determine current tab.",
        });
        return;
      }

      await chrome.tabs.update(currentTabId, {
        url: message.absoluteUrl,
      });

      sendResponse({
        type: "assistant",
        text: "Navigation started.",
      });

      return;
    }

    sendResponse({
      type: "assistant",
      text: "Unknown message type.",
    });
  })().catch((error) => {
    console.error("background: onMessage unhandled error", error);
    sendResponse({
      type: "assistant",
      text: `Error: ${error.message}`,
    });
  });

  return true;
});