// EPOCH Team Management — admin-users Edge Function
// Lets an active admin create staff logins (email + starting password) and
// set a new password for a staff member. The service key never leaves the server.
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Who is calling? Must be an active admin.
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const { data: auth, error: authErr } = await admin.auth.getUser(token);
  if (authErr || !auth?.user) return json({ error: "Please sign in again" }, 401);
  const caller = auth.user;
  const { data: me } = await admin.from("profiles").select("role, status").eq("id", caller.id).single();
  if (!me || me.role !== "admin" || me.status !== "active") return json({ error: "Only admins can manage accounts" }, 403);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "Invalid request" }, 400); }

  const log = (action: string, entityId: string, details: Record<string, unknown>) =>
    admin.from("activity_log").insert({ actor: caller.id, action, entity: "accounts", entity_id: entityId, details });

  // ---- Create an account ----
  if (body.action === "create") {
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");
    const full_name = String(body.full_name || "").trim();
    const phone = String(body.phone || "").trim() || null;
    const role = body.role === "admin" ? "admin" : "staff";
    const job_role_id = body.job_role_id ? String(body.job_role_id) : null;
    const commission_rate = body.commission_rate === null || body.commission_rate === undefined || body.commission_rate === ""
      ? null : Number(body.commission_rate);

    if (!full_name) return json({ error: "Enter the full name" }, 400);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: "Enter a valid email address" }, 400);
    if (password.length < 8) return json({ error: "The password must be at least 8 characters" }, 400);
    if (commission_rate !== null && !(commission_rate >= 0 && commission_rate <= 100)) {
      return json({ error: "Commission must be between 0 and 100" }, 400);
    }

    const { data, error } = await admin.auth.admin.createUser({
      email, password, email_confirm: true,
      user_metadata: { full_name, phone },
      app_metadata: { created_by_admin: true, created_by: caller.id, role, job_role_id, commission_rate },
    });
    if (error) {
      const msg = /already|registered|exists/i.test(error.message) ? "An account with this email already exists" : error.message;
      return json({ error: msg }, 400);
    }
    await log("create", data.user.id, { email, full_name, role, job_role_id });
    return json({ id: data.user.id, email });
  }

  // ---- Set a new password for a staff member ----
  if (body.action === "set_password") {
    const userId = String(body.user_id || "");
    const password = String(body.password || "");
    if (password.length < 8) return json({ error: "The password must be at least 8 characters" }, 400);
    const { data: target } = await admin.from("profiles").select("role, full_name").eq("id", userId).single();
    if (!target) return json({ error: "Account not found" }, 404);
    if (target.role === "admin" && userId !== caller.id) {
      return json({ error: "Admins change their own password from My Profile" }, 403);
    }
    const { error } = await admin.auth.admin.updateUserById(userId, { password });
    if (error) return json({ error: error.message }, 400);
    await log("password_reset", userId, { full_name: target.full_name });
    return json({ ok: true });
  }

  return json({ error: "Unknown action" }, 400);
});
