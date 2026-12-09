import { createClient } from "@supabase/supabase-js";

const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
const GEOS = ["IN", "US", "GB", "AE", "AU"];
const TOPICS_PER_RUN = 5;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clean = (s) => s.replace(/<!\[CDATA\[|\]\]>/g, "").trim();

// 1. TRENDS
function parseTraffic(s) {
  const m = s.match(/([\d.,]+)\s*([KM])?/i);
  if (!m) return 0;
  const n = parseFloat(m[1].replace(/,/g, ""));
  const u = (m[2] || "").toUpperCase();
  return u === "M" ? n * 1e6 : u === "K" ? n * 1e3 : n;
}

async function trendsFor(geo) {
  try {
    const xml = await (await fetch(`https://trends.google.com/trending/rss?geo=${geo}`)).text();
    return xml.split("<item>").slice(1).map((it) => {
      const get = (t) => clean(it.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`))?.[1] ?? "");
      const urls = [...it.matchAll(/<ht:news_item_url>([\s\S]*?)<\/ht:news_item_url>/g)].map((m) => clean(m[1]));
      return { geo, title: get("title"), traffic: parseTraffic(get("ht:approx_traffic")), urls };
    });
  } catch {
    return [];
  }
}

async function getTopTopics() {
  const all = (await Promise.all(GEOS.map(trendsFor))).flat().filter((t) => t.title);
  const map = new Map();
  for (const t of all) {
    const key = t.title.toLowerCase();
    const e = map.get(key) ?? { key, title: t.title, score: 0, geos: new Set(), urls: [] };
    e.geos.add(t.geo);
    e.score = Math.max(e.score, t.traffic);
    e.urls.push(...t.urls);
    map.set(key, e);
  }
  return [...map.values()]
    .sort((a, b) => b.geos.size * 1e7 + b.score - (a.geos.size * 1e7 + a.score))
    .slice(0, 30);
}

// 2. ARTICLES
async function pageText(url) {
  try {
    const html = await (await fetch(url, { signal: AbortSignal.timeout(8000) })).text();
    return html
      .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .slice(0, 3500);
  } catch {
    return "";
  }
}

async function findArticles(title, seedUrls) {
  let urls = [];
  try {
    const q = encodeURIComponent(`"${title}" sourcelang:english`);
    const r = await fetch(
      `https://api.gdeltproject.org/api/v2/doc/doc?query=${q}&mode=artlist&format=json&maxrecords=5&sort=datedesc&timespan=1d`
    );
    const j = await r.json();
    urls = (j.articles ?? []).map((a) => ({ url: a.url, title: a.title }));
  } catch {}
  if (urls.length === 0) urls = seedUrls.slice(0, 3).map((u) => ({ url: u }));

  const out = [];
  for (const a of urls.slice(0, 3)) {
    const text = await pageText(a.url);
    if (text.length > 300) out.push({ url: a.url, title: a.title ?? "", text });
  }
  return out;
}

// 3. HINGLISH SUMMARY (Gemini)
const PROMPT = `You are a news editor for Indian readers.
Summarize the articles below about the topic in 3 short bullets in Hinglish
(Hindi written in Roman script, mixed naturally with English words, like everyday WhatsApp chat).

Rules:
- Use ONLY facts from the supplied text. Never add anything.
- Keep names, places, numbers and dates exactly accurate.
- Neutral, respectful tone. For war, deaths, or communal issues stay strictly factual.
- If the text is not actually news about the topic, return {"skip": true}.
- Output ONLY JSON: {"headline_en":"...","headline":"<Hinglish headline>","bullets":["..","..",".."]}

Example bullet: "US ne naye tariffs announce kiye hain, jisse global markets mein halchal hai."`;

async function summarize(topic, arts) {
  const body = arts.map((a, i) => `[${i + 1}] ${a.url}\n${a.text}`).join("\n\n");
  const r = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${process.env.GEMINI_MODEL}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: PROMPT }] },
        contents: [{ role: "user", parts: [{ text: `Topic: ${topic}\n\n${body}` }] }],
        generationConfig: { responseMimeType: "application/json" },
      }),
    }
  );
  const j = await r.json();
  if (!j.candidates) throw new Error("Gemini error: " + JSON.stringify(j).slice(0, 300));
  const txt = j.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
  const json = txt.match(/\{[\s\S]*\}/)?.[0];
  if (!json) return null;
  const parsed = JSON.parse(json);
  return parsed.skip ? null : parsed;
}

// 4. MAIN
async function main() {
  const topics = await getTopTopics();
  console.log("trending topics found:", topics.length);
  const { data: existing } = await db
    .from("stories")
    .select("topic_key")
    .in("topic_key", topics.map((t) => t.key));
  const done = new Set((existing ?? []).map((r) => r.topic_key));

  let saved = 0;
  for (const t of topics.filter((t) => !done.has(t.key)).slice(0, TOPICS_PER_RUN)) {
    try {
      const arts = await findArticles(t.title, t.urls);
      await sleep(5500); // GDELT: about 1 request per 5 seconds
      if (arts.length === 0) { console.log("no articles:", t.title); continue; }
      const s = await summarize(t.title, arts);
      if (!s) { console.log("skipped:", t.title); continue; }
      const { error } = await db.from("stories").upsert({
        topic_key: t.key,
        topic: t.title,
        geos: [...t.geos],
        headline: s.headline,
        headline_en: s.headline_en,
        bullets: s.bullets,
        sources: arts.map((a) => ({ url: a.url, title: a.title })),
      });
      if (error) throw new Error(error.message);
      saved++;
      console.log("saved:", t.title);
    } catch (e) {
      console.error("topic failed:", t.title, e.message);
    }
  }
  await db.from("stories").delete().lt("created_at", new Date(Date.now() - 7 * 864e5).toISOString());
  console.log({ checked: topics.length, saved });
}

main();
    
