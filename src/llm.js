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

/**
 * Ranking titles needs little deliberation, and hidden thinking is the main
 * source of delay, so "auto" asks for none. Some models refuse that, and some
 * refuse optional fields altogether, so each refusal moves one step down. The
 * step that worked is remembered while the instance is warm.
 */
const PLAIN = "plain";
const stepsFor = (ai) => (ai.reasoning === "auto" ? ["none", "minimal", PLAIN] : [ai.reasoning, PLAIN]);
const workingStep = new Map();

const isOpenRouter = (baseUrl) => new URL(baseUrl).hostname.endsWith("openrouter.ai");
const isOpenAI = (baseUrl) => new URL(baseUrl).hostname === "api.openai.com";

export function buildRequestBody(ai, model, messages, effort) {
  const body = { model, messages, stream: true };
  if (effort !== PLAIN) {
    body[isOpenAI(ai.baseUrl) ? "max_completion_tokens" : "max_tokens"] = ai.maxTokens;
    if (ai.temperature !== undefined) body.temperature = ai.temperature;
    if (isOpenRouter(ai.baseUrl)) body.reasoning = { effort };
    else body.reasoning_effort = effort;
  }
  if (isOpenRouter(ai.baseUrl) && ai.fast) body.provider = { sort: "throughput" };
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
  const steps = stepsFor(ai);
  const id = `${ai.baseUrl} ${model} ${ai.reasoning}`;
  for (let step = workingStep.get(id) || 0; ; step++) {
    const res = await fetch(`${ai.baseUrl}/chat/completions`, {
      method: "POST",
      headers: buildHeaders(ai),
      body: JSON.stringify(buildRequestBody(ai, model, messages, steps[step])),
      redirect: "error",
      signal,
    });
    if (res.ok) {
      workingStep.set(id, step);
      return res;
    }
    await res.body?.cancel();
    const refused = res.status === 400 || res.status === 422;
    if (!refused || step >= steps.length - 1) throw new LlmError(explainStatus(res.status, model), res.status);
  }
}

async function* readContent(res, onSource, onUsage) {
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
      for (const note of event.choices?.[0]?.delta?.annotations || []) if (note.url_citation) onSource?.(note.url_citation);
      if (event.usage) onUsage?.(event.usage);
      const content = event.choices?.[0]?.delta?.content;
      if (typeof content === "string" && content) yield content;
    }
  }
}

/**
 * Calls onLine for every completed line, and onText, when given, for every piece
 * as it arrives. Resolves with { model, firstTokenMs }.
 *
 * Providers are usually quick but now and then take many seconds to begin. So
 * when nothing has been written after `patienceMs`, the backup model starts as
 * well, without giving up on the first, and whichever writes first is used. A
 * failure before the first word starts the backup at once.
 */
export function streamLines({ ai, messages, signal, patienceMs, onLine, onText, onSource, onUsage }) {
  const models = [ai.model, ai.fallbackModel].filter(Boolean);
  const started = Date.now();
  const running = new Set();
  let next = 0;
  let winner = null;
  let timer = null;

  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const startNext = () => {
      clearTimeout(timer);
      if (winner || signal.aborted || next >= models.length) return;
      const run = { model: models[next++], stop: new AbortController() };
      running.add(run);
      if (patienceMs && next < models.length) timer = setTimeout(startNext, patienceMs);
      attempt(run).then(resolve, (error) => {
        running.delete(run);
        if (signal.aborted || winner === run) reject(error);
        else if (!winner && next < models.length) startNext();
        else if (!winner && !running.size) reject(error);
      });
    };

    async function attempt(run) {
      try {
        const res = await open(ai, run.model, messages, AbortSignal.any([signal, run.stop.signal]));
        let buffer = "";
        let firstTokenMs = null;
        for await (const text of readContent(res, (source) => winner === run && onSource?.(source), onUsage)) {
          if (!winner) {
            winner = run;
            firstTokenMs = Date.now() - started;
            clearTimeout(timer);
            for (const other of running) if (other !== run) other.stop.abort();
          }
          if (winner !== run) throw new LlmError("Another model answered first.");
          onText?.(text);
          buffer += text;
          const lines = buffer.split("\n");
          buffer = lines.pop();
          for (const line of lines) onLine(line);
        }
        if (firstTokenMs === null) {
          throw new LlmError(`The model "${run.model}" returned nothing. It may have spent its whole output limit thinking.`, 502);
        }
        if (buffer.trim()) onLine(buffer);
        return { model: run.model, firstTokenMs };
      } catch (error) {
        if (signal.aborted || error instanceof LlmError) throw error;
        throw new LlmError(explainStatus(0, run.model));
      }
    }

    startNext();
  }).finally(() => clearTimeout(timer));
}
