import { env } from "../config/env.js";

const timeoutSignal = () => AbortSignal.timeout(25000);

async function gemini(prompt) {
  if (!env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is not configured");
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(env.GEMINI_MODEL)}:generateContent`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.75, responseMimeType: "application/json" } }),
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
      temperature: 0.75,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: "Return valid JSON only. Write original, fact-conscious Hindi YouTube Shorts in natural spoken language. Avoid generic AI phrasing." },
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
    "Create exactly " + count + " original Hindi YouTube Shorts scripts based on these current topic leads.",
    "Treat topic names as leads, not proof. Never invent breaking-news details, statistics, quotes, allegations or causal claims. If a fact is uncertain, omit it or clearly qualify it.",
    "STYLE: Write like a smart, relatable Indian creator speaking naturally to one person. Use everyday spoken Hindi, varied sentence lengths, contractions and natural transitions. No formal essay language, robotic intros, fake excitement, repeated 'दोस्तों', 'क्या आप जानते हैं' clichés, or unnatural translations. The narration should sound conversational and specific, not like an AI summary.",
    "STORY: Open with a concrete curiosity gap or surprising detail. Explain one clear idea with a beginning, development and satisfying payoff. Avoid listicle filler. Keep the spoken script roughly 25-45 seconds.",
    "Each item must contain: title, hook, scriptHindi, visualPlan, narrationSeconds (20-55), description, hashtags, factChecks (array), sourceUrls (array).",
    "visualPlan MUST be exactly 5 objects. Each object has: query (short, specific ENGLISH stock-footage search phrase describing a real moving scene; not abstract concepts or text), caption (short natural Hindi overlay, 2-6 words). Make the five scenes visually distinct and follow the narration in order. Prefer real-world footage: people doing things, places, machines, city life, nature, close-ups. Do not request charts, logos, text, screenshots or AI-generated imagery.",
    "Use authentic, human storytelling. No copied source-video scripts, no claims that the narrator personally witnessed something. Output valid JSON only.",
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
