// saas.sample.js — copy to saas.js and customize for your SaaS.
//
// This file is the single place where you register your SaaS tools and expose
// the helpers that background.js needs. background.js never imports tools directly.

// Import each tool file you created in tools/.
import * as yourToolWorkflow from "./tools/your-tool-name.js";
// import * as anotherToolWorkflow from "./tools/another-tool.js";

// ─── Workflow Registry ────────────────────────────────────────────────────────
// Keys must match toolDefinition.name in each tool file.

export const workflows = {
  your_tool_name: yourToolWorkflow,
  // another_tool: anotherToolWorkflow,
};

// ─── Tools ───────────────────────────────────────────────────────────────────

export function getTools() {
  return Object.values(workflows).map((wf) => wf.toolDefinition);
}

// ─── Config ──────────────────────────────────────────────────────────────────

export async function getConfig() {
  const url = chrome.runtime.getURL("config/config.json");
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(`Could not load ${url}: ${response.status}`);
  }

  return response.json();
}

// ─── User Context ─────────────────────────────────────────────────────────────
// If your SaaS has a user-context tool, add a per-origin cache here.
// Otherwise use a no-op.

// const _userContextCache = {};
// export async function fetchUserContext(pageOrigin) {
//   if (_userContextCache[pageOrigin]) return _userContextCache[pageOrigin];
//   const result = await yourUserContextWorkflow.executeWorkflow({}, pageOrigin);
//   _userContextCache[pageOrigin] = result;
//   return result;
// }

// No-op fallback if you don't have a user-context tool yet:
export async function fetchUserContext(_pageOrigin) { return {}; }

// ─── System Prompt ────────────────────────────────────────────────────────────
// Customize this prompt for your SaaS. Receives the loaded config object and
// the current user context returned by fetchUserContext.

export function getSystemPrompt(config, userContext) {
  return `You are ${config.saas_name} Virtual Assistant, helping ${config.saas_name} customers.
You have access to ${config.saas_name}'s API methods through the tools provided.
Before executing any action that modifies customer data, you MUST ask the customer for explicit confirmation in plain language.
Never help anything other than ${config.saas_name} related tasks. If the user asks for something outside of ${config.saas_name} use, respond with "Sorry, I can only help with ${config.saas_name} related tasks."
Keep your answers very short and to the point as human agents do in customer contact centers.
When you have to answer long (like nested content) use markdown format to make it easy to read.
Today is ${new Date().toLocaleDateString()}.
Profile information for the current customer:
${JSON.stringify(userContext)}`;
}
