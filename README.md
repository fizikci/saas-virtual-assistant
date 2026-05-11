# SaaS Agentic Overlay (Chrome Extension)

A white-label Manifest V3 Chrome extension that injects a floating AI chat assistant into any SaaS web application. The assistant is powered by an OpenAI-compatible LLM and executes hardcoded workflow tools that call the SaaS's own APIs using the user's active browser session.

## Architecture

```
contentScript.js      — injects the Shadow DOM UI, reads config, captures user input
background.js         — service worker: drives the LLM agentic loop, executes tools
saas.js               — SaaS-specific wiring: registers tools, defines system prompt
tools/<name>.js       — one file per workflow (e.g. get-user-context.js, book-flight.js)
config/config.json    — LLM credentials, SaaS name, UI strings
manifest.json         — Chrome extension manifest with host permissions
assets/toggle-btn.png — toggle button icon
```

`background.js` and `contentScript.js` are generic and never need to change between SaaS deployments. All customization lives in `saas.js`, `tools/`, `config/config.json`, and `manifest.json`.

## Setup

The files below are gitignored because they contain SaaS-specific configuration. Copy each sample, rename it, and fill in your values before loading the extension.

| Copy this sample | To this path | What to update |
|---|---|---|
| `saas-extension/manifest.sample.json` | `saas-extension/manifest.json` | Extension name, `host_permissions`, and `content_scripts.matches` for your SaaS domain |
| `saas-extension/config/config.sample.json` | `saas-extension/config/config.json` | `saas_name`, `assistant_subtitle`, `welcome_prompt`, LLM `model`, and `apiKey` |
| `saas-extension/saas.sample.js` | `saas-extension/saas.js` | Import your tool files, register them in `workflows`, customize the system prompt |
| `saas-extension/tools/tool.js.sample` | `saas-extension/tools/<your-tool>.js` | Implement `toolDefinition` and `executeWorkflow` for each SaaS workflow |
| `saas-extension/assets/toggle-btn-sample.png` | `saas-extension/assets/toggle-btn.png` | Your own icon (32×32 or 48×48 PNG) |

## config/config.json Reference

| Key | Required | Description |
|---|---|---|
| `saas_name` | Yes | Used in the assistant label and system prompt |
| `assistant_subtitle` | No | Subtitle shown in the chat header (default: `"Virtual Assistant"`) |
| `welcome_prompt` | No | Instruction appended to the hidden opening message sent to the LLM |
| `llm.enabled` | Yes | Set to `true` to enable the LLM |
| `llm.baseUrl` | Yes | OpenAI-compatible chat completions endpoint |
| `llm.model` | Yes | Model name (e.g. `"gpt-4o"`) |
| `llm.apiKey` | Yes | API key — keep this out of version control |

## Writing a Tool

Each workflow tool is a plain ES module in `tools/`. Use `tools/tool.js.sample` as a starting point. A tool exports:

- **`toolDefinition`** — name, description, and `argsSchema` that the LLM uses to decide when and how to call the tool
- **`executeWorkflow(args, pageOrigin, onProgress)`** — implementation; uses `credentials: "include"` so the active browser session is reused automatically

Register every tool in `saas.js` under the `workflows` map.

## Load Unpacked Extension

1. Open Chrome and go to `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select the `saas-extension` folder.
5. Navigate to your SaaS app — the assistant toggle button appears in the bottom-right corner.

## Features

- Floating toggle button + chat drawer injected via Shadow DOM (no style conflicts)
- Chat history persisted in `chrome.storage.local`
- Agentic LLM loop with multi-step tool execution (up to 5 iterations)
- Progress updates streamed to the UI while tools execute
- Voice input via the Web Speech / Whisper API
- Configurable assistant name, subtitle, and welcome prompt from `config.json`
- Works with any OpenAI-compatible LLM endpoint

## Notes

- Tool API calls use `credentials: "include"` — no separate auth tokens needed; the user's SaaS session is reused automatically.
- The LLM never sees raw API endpoints. Complex multi-step sequences are encapsulated in `tools/*.js` so the model only needs to pick the right tool and supply the right arguments.
- The service worker (`background.js`) is the only code with access to the API key.

