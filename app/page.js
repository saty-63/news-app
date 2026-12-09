import { createClient } from "@supabase/supabase-js";

export const revalidate = 60; // refresh data every minute

export default async function Home() {
  const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
  const { data: stories } = await db
    .from("stories")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(30);

  return (
    <main style={{ maxWidth: 680, margin: "0 auto", padding: 16, fontFamily: "system-ui" }}>
      <h1>Duniya Aaj Ki 🌍</h1>
      {(stories ?? []).length === 0 && <p>Stories aa rahi hain... thodi der mein check karein.</p>}
      {(stories ?? []).map((s) => (
        <article key={s.id} style={{ borderBottom: "1px solid #ddd", padding: "16px 0" }}>
          <h2 style={{ fontSize: 20, margin: 0 }}>{s.headline}</h2>
          <small>
            {s.geos?.join(" · ")} · {new Date(s.created_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}
          </small>
          <ul>
            {s.bullets?.map((b, i) => (
              <li key={i}>{b}</li>
            ))}
          </ul>
          <small>
            Sources:{" "}
            {s.sources?.map((x, i) => (
              <a key={i} href={x.url} target="_blank" rel="noreferrer">
                [{i + 1}]{" "}
              </a>
            ))}
          </small>
        </article>
      ))}
      <p>
        <small>AI-generated summaries. Always check the sources.</small>
      </p>
    </main>
  );
}
