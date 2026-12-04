// EPOCH Team Management — send-push Edge Function
// GET  -> returns the Web Push public key (creates the key pair on first use)
// POST -> called by the database trigger for each new notification (needs x-push-secret);
//         sends it to every device the person turned notifications on for.
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const APP_URL = "https://epochlanka.github.io/epoch-team-management/";

async function config(): Promise<Record<string, string>> {
  const { data, error } = await db.rpc("push_config");
  if (error) throw error;
  let cfg = (data || {}) as Record<string, string>;
  if (!cfg.vapid_public || !cfg.vapid_private) {
    const keys = webpush.generateVAPIDKeys();
    const { error: e2 } = await db.rpc("push_store_vapid", { p_public: keys.publicKey, p_private: keys.privateKey });
    if (e2) throw e2;
    cfg = ((await db.rpc("push_config")).data || {}) as Record<string, string>;
  }
  return cfg;
}

const sameSecret = (a: string, b: string) => {
  if (!a || !b || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const cfg = await config();
    if (req.method === "GET") return json({ publicKey: cfg.vapid_public });
    if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
    if (!sameSecret(req.headers.get("x-push-secret") || "", cfg.push_hook_secret)) return json({ error: "Forbidden" }, 403);

    webpush.setVapidDetails(APP_URL, cfg.vapid_public, cfg.vapid_private);
    const body = await req.json();

    // Delivery check used when setting up: send a sample to the given subscription
    if (body.action === "test" && body.subscription) {
      try {
        const r = await webpush.sendNotification(body.subscription, JSON.stringify({ title: "EPOCH test", body: "Push works" }), { TTL: 60 });
        return json({ ok: true, status: r.statusCode });
      } catch (err) {
        const e = err as { statusCode?: number; body?: string; message?: string };
        return json({ ok: false, status: e.statusCode, detail: String(e.body || e.message).slice(0, 300) });
      }
    }

    const { data: n } = await db.from("notifications").select("id, user_id, title, body, link").eq("id", body.notification_id).single();
    if (!n) return json({ error: "Notification not found" }, 404);
    const [{ data: subs }, { count: unread }] = await Promise.all([
      db.from("push_subscriptions").select("id, endpoint, p256dh, auth").eq("user_id", n.user_id),
      db.from("notifications").select("id", { count: "exact", head: true }).eq("user_id", n.user_id).is("read_at", null),
    ]);

    const payload = JSON.stringify({ id: n.id, title: n.title, body: n.body || "", link: n.link || "", unread: unread || 0 });
    let sent = 0;
    await Promise.all((subs || []).map(async (s) => {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload,
          { TTL: 60 * 60 * 24, urgency: "high", topic: String(n.id).replace(/-/g, "").slice(0, 32) });
        sent++;
        await db.from("push_subscriptions").update({ last_used_at: new Date().toISOString() }).eq("id", s.id);
      } catch (err) {
        const code = (err as { statusCode?: number }).statusCode;
        // The device unsubscribed or the app was removed: forget it
        if (code === 404 || code === 410) await db.from("push_subscriptions").delete().eq("id", s.id);
        else console.error("push failed", code, (err as Error).message);
      }
    }));
    return json({ sent, devices: subs?.length || 0 });
  } catch (err) {
    console.error(err);
    return json({ error: "Push service error" }, 500);
  }
});
