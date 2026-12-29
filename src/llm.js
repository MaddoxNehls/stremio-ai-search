/**
 * Streams a chat completion from any OpenAI-compatible provider, one line at a
 * time, so lookups can start while the model is still writing.
 */
export class LlmError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.status = status;
  }
}

// Optional fields a model has already refused; remembered while the instance is warm.
const plainModels = new Set();

const isOpenRouter = (baseUrl) => new URL(baseUrl).hostname.endsWith("openrouter.ai");
const isOpenAI = (baseUrl) => new URL(baseUrl).hostname === "api.openai.com";

export function buildRequestBody(ai, model, messages) {
  const body = { model, messages, stream: true };
  if (!plainModels.has(`${ai.baseUrl} ${model}`)) {
    body[isOpenAI(ai.baseUrl) ? "max_completion_tokens" : "max_tokens"] = ai.maxTokens;
    if (ai.temperature !== undefined) body.temperature = ai.temperature;
    if (isOpenRouter(ai.baseUrl)) {
      // Ranking titles needs little deliberation, and hidden thinking is the main source of delay.
      body.reasoning = { effort: ai.reasoning === "auto" ? "minimal" : ai.reasoning };
      if (ai.fast) body.provider = { sort: "throughput" };
    } else if (ai.reasoning !== "auto") {
      body.reasoning_effort = ai.reasoning;
    }
  }
  return { ...body, ...ai.body };
}

function buildHeaders(ai) {
  const headers = { "Content-Type": "application/json" };
  for (const [name, value] of Object.entries(ai.headers || {})) {
    if (/^[\w-]+$/.test(name) && !/^(host|content-length|content-type)$/i.test(name)) {
      headers[name] = String(value).replace(/[\r\n]/g, "");
    }
  }
  if (ai.key) headers.Authorization = `Bearer ${ai.key}`;
  return headers;
}

/** Turns a provider failure into something a person can act on from the sofa. */
export function explainStatus(status, model) {
  if (status === 401 || status === 403) return "Your AI provider rejected the API key.";
  if (status === 402) return "Your AI provider account is out of credit.";
  if (status === 404) return `The model "${model}" was not found at your AI provider.`;
  if (status === 429) return "Your AI provider is rate limiting requests. Wait a moment and search again.";
  if (status === 400 || status === 422) return `The model "${model}" refused the request. Try another model.`;
  return "The AI provider did not answer in time.";
}

async function open(ai, model, messages, signal) {
  const url = `${ai.baseUrl}/chat/completions`;
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      method: "POST",
      headers: buildHeaders(ai),
      body: JSON.stringify(buildRequestBody(ai, model, messages)),
      redirect: "error",
      signal,
    });
    if (res.ok) return res;
    await res.body?.cancel();
    // Providers disagree about optional fields. On a refusal, retry once without them.
    const id = `${ai.baseUrl} ${model}`;
    if ((res.status === 400 || res.status === 422) && attempt === 0 && !plainModels.has(id)) {
      plainModels.add(id);
      continue;
    }
    throw new LlmError(explainStatus(res.status, model), res.status);
  }
}

async function* readContent(res) {
  if (!/event-stream/.test(res.headers.get("content-type") || "")) {
    const data = await res.json();
    if (data.error) throw new LlmError("The AI provider returned an error.", Number(data.error.code) || 502);
    yield data.choices?.[0]?.message?.content || "";
    return;
  }
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let end;
    while ((end = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (payload === "[DONE]") return;
      let event;
      try {
        event = JSON.parse(payload);
      } catch {
        continue;
      }
      if (event.error) throw new LlmError("The AI provider returned an error.", Number(event.error.code) || 502);
      const content = event.choices?.[0]?.delta?.content;
      if (typeof content === "string" && content) yield content;
    }
  }
}

/**
 * Calls onLine for every completed line. Resolves with { model, firstTokenMs }.
 * Falls back to the second model when the first fails or stays silent for
 * `patienceMs`, but only while nothing has been written yet.
 */
export async function streamLines({ ai, messages, signal, patienceMs, onLine }) {
  const models = [ai.model, ai.fallbackModel].filter(Boolean);
  let lastError;
  for (const [index, model] of models.entries()) {
    const started = Date.now();
    const silence = new AbortController();
    const hasNext = index < models.length - 1;
    const timer = hasNext && patienceMs ? setTimeout(() => silence.abort(), patienceMs) : null;
    let firstTokenMs = null;
    try {
      const res = await open(ai, model, messages, AbortSignal.any([signal, silence.signal]));
      let buffer = "";
      for await (const text of readContent(res)) {
        if (firstTokenMs === null) {
          firstTokenMs = Date.now() - started;
          clearTimeout(timer);
        }
        buffer += text;
        const lines = buffer.split("\n");
        buffer = lines.pop();
        for (const line of lines) onLine(line);
      }
      if (buffer.trim()) onLine(buffer);
      if (firstTokenMs === null) {
        throw new LlmError(`The model "${model}" returned nothing. It may have spent its whole output limit thinking.`, 502);
      }
      return { model, firstTokenMs };
    } catch (error) {
      if (signal.aborted) throw error;
      lastError = error instanceof LlmError ? error : new LlmError(explainStatus(0, model));
      if (firstTokenMs !== null) throw lastError;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}
