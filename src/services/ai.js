import { env } from "../config/env.js";

const timeoutSignal = () => AbortSignal.timeout(25000);

async function gemini(prompt) {
  if (!env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is not configured");
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(env.GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.7, responseMimeType: "application/json" } }),
    signal: timeoutSignal()
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error?.message || `Gemini request failed (${response.status})`);
  return data.candidates?.[0]?.content?.parts?.map((part) => part.text || "").join("") || "";
}

async function groq(prompt) {
  if (!env.GROQ_API_KEY) throw new Error("GROQ_API_KEY is not configured");
  const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${env.GROQ_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({
      model: env.GROQ_MODEL,
      temperature: 0.7,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: "Return valid JSON only. Create original, factual Hindi YouTube Shorts scripts. Do not invent facts or copy source video scripts." },
        { role: "user", content: prompt }
      ]
    }),
    signal: timeoutSignal()
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error?.message || `Groq request failed (${response.status})`);
  return data.choices?.[0]?.message?.content || "";
}

export async function generateShortScripts(topics, count = 5) {
  if (!Array.isArray(topics) || topics.length < 1 || topics.length > 3) {
    throw new Error("Provide between 1 and 3 researched topics");
  }
  if (!Number.isInteger(count) || count < 1 || count > 5) throw new Error("count must be between 1 and 5");
  const prompt = [
    "Create exactly " + count + " original Hindi YouTube Shorts concepts based on these current topics.",
    "Treat topic names as leads, not proof. Do not assert unverified breaking-news details, statistics, quotes or allegations.",
    "Each item must contain: title, hook, scriptHindi, visualPlan, narrationSeconds (20-55), description, hashtags, factChecks (array), sourceUrls (array).",
    "Use natural spoken Hindi, strong but not misleading hooks, original wording, no copied footage or scripts.",
    "Return JSON in this shape: {\"scripts\":[...]}.",
    "Topics: " + JSON.stringify(topics)
  ].join("\n");
  const errors = [];
  for (const [provider, fn] of [["gemini", gemini], ["groq", groq]]) {
    try {
      const raw = await fn(prompt);
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, "").trim());
      if (!Array.isArray(parsed.scripts) || parsed.scripts.length !== count) throw new Error("Provider returned an unexpected script count");
      return { provider, scripts: parsed.scripts };
    } catch (error) {
      errors.push({ provider, message: error.message });
    }
  }
  throw new Error("Both AI providers failed: " + errors.map((e) => e.provider + ": " + e.message).join("; "));
}
