const ChatCompletions = require("./chat-completions");
const { ready, transcribe } = require("./local-services");

// An OpenAI-compatible Chat Completions server chosen by the user: a LiteLLM or
// vLLM gateway, llama.cpp server, LM Studio and the like. The base URL ends at
// /v1. The model must accept images and function tools; Opensky cannot read
// that from a generic /models list, so the user picks the model.
function customBase(value) {
  if (typeof value !== "string") return "";
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return "";
  }
  if (!["https:", "http:"].includes(url.protocol)) return "";
  if (url.username || url.password || url.search || url.hash) return "";
  return url.origin + url.pathname.replace(/\/+$/, "");
}

async function customModels(base, key, request = fetch) {
  const root = customBase(base);
  if (!root)
    throw Error("Enter a valid base URL, for example https://host/v1.");
  const response = await request(root + "/models", {
    signal: AbortSignal.timeout(8000),
    redirect: "error",
    headers: key ? { Authorization: "Bearer " + key } : {},
  });
  if (response.status === 401 || response.status === 403)
    throw Error("The server refused the API key.");
  if (!response.ok)
    throw Error("Model list unavailable (" + response.status + ").");
  const { data } = await response.json();
  return (Array.isArray(data) ? data : [])
    .map((m) => m?.id)
    .filter(
      (id) => typeof id === "string" && /^[~a-zA-Z0-9._:/@-]{1,160}$/.test(id),
    )
    .sort((a, b) => a.localeCompare(b))
    .map((id) => ({ id }));
}

class Custom extends ChatCompletions {
  static label = "Custom endpoint";
  static rate = 16000;

  constructor(key, callbacks, request) {
    super(key, callbacks, request);
    const root = customBase(callbacks.base);
    if (!root) throw Error("Set the custom endpoint base URL in Settings.");
    this.endpoint = root + "/chat/completions";
    this.speech.pauseBlocks = 13;
  }
  // Reasoning models answer faster for short desktop steps without thinking.
  // Servers that do not know these fields ignore them.
  options() {
    return { chat_template_kwargs: { enable_thinking: false } };
  }
  voiceReady() {
    return ready("whisper", this.request);
  }
  transcribe(audio, signal) {
    return transcribe(audio, this.request, signal, this.language);
  }
}
module.exports = { Custom, customBase, customModels };
