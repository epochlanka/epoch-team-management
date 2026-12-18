// In-memory stand-in for supabase-js with realistic sample data, for layout and UI tests only.
// Used by dev/serve-test.sh; never published. ?role=admin (default) or ?role=staff
(() => {
  const role = new URLSearchParams(location.search).get("role") || "admin";
  const today = new Date().toISOString().slice(0, 10), month = today.slice(0, 7) + "-01";
  const now = new Date().toISOString();
  const A = "a1", S = "s1";
  const DB = {
    job_roles: [
      { id: "jr1", name: "Sales Assistant", description: "Sells EPOCH systems and earns commission on approved sales", default_commission: 5 },
      { id: "jr2", name: "Developer", description: "Builds and supports client systems", default_commission: 0 },
    ],
    profiles: [
      { id: A, full_name: "Hishma Dilshar", email: "admin@x.lk", role: "admin", status: "active", position: "Partner / Administrator", commission_rate: 0, share_percent: 20, joined_on: "2026-01-01" },
      { id: "a2", full_name: "Ravindu Perera", email: "r@x.lk", role: "admin", status: "active", position: "Partner / Administrator", commission_rate: 0, share_percent: 20, joined_on: "2026-01-01" },
      { id: "a3", full_name: "Hansa Fernando", email: "h@x.lk", role: "admin", status: "active", position: "Partner / Administrator", commission_rate: 0, share_percent: 20, joined_on: "2026-01-01" },
      { id: S, full_name: "Kasun Silva", email: "kasun@x.lk", role: "staff", status: "active", position: "Sales Assistant", job_role_id: "jr1", commission_rate: 5, joined_on: "2026-02-01", phone: "0771234567", bank_name: "BOC Colombo", bank_account: "0012345678" },
      { id: "s2", full_name: "Nimali Jayasinghe", email: "nimali@x.lk", role: "staff", status: "active", position: "Sales Assistant", job_role_id: "jr1", commission_rate: 5, joined_on: "2026-03-15", phone: "0719876543" },
      { id: "s3", full_name: "Tharindu Wickramasinghe", email: "tharindu@x.lk", role: "staff", status: "active", position: "Developer", job_role_id: "jr2", commission_rate: 0, joined_on: "2026-05-01" },
    ],
    tasks: [
      { id: "t1", title: "Sell 5 school systems", description: "Target for December. Focus on Kandy and Matale schools.", assigned_to: S, priority: "high", status: "in_progress", progress: 40, due_date: today, period: month },
      { id: "t2", title: "Follow up with Royal College", assigned_to: S, priority: "medium", status: "todo", progress: 0, due_date: "2026-12-20", period: month },
      { id: "t3", title: "Demo POS system to 3 shops", assigned_to: "s2", priority: "medium", status: "review", progress: 90, due_date: "2026-12-15", period: month },
      { id: "t4", title: "Fix invoice printing bug", description: "Client reported wrong totals on A5 paper.", assigned_to: "s3", priority: "high", status: "done", progress: 100, due_date: "2026-12-02", period: month },
    ],
    work_logs: [
      { id: "w1", staff_id: S, task_id: "t1", log_date: today, summary: "Visited 3 schools in Kandy and gave demos to two principals.", hours: 6, created_at: now },
      { id: "w2", staff_id: "s2", task_id: "t3", log_date: today, summary: "Demoed POS at 2 shops in Nugegoda; one wants a quote.", hours: 5, created_at: now },
    ],
    sales: [
      { id: "x1", staff_id: S, client_name: "Royal College", client_contact: "0112345678", product: "School Management System", amount: 250000, commission_rate: 5, commission_amount: 12500, sale_date: today, status: "pending", created_at: now },
      { id: "x2", staff_id: S, client_name: "ABC Pvt Ltd", product: "POS", amount: 100000, commission_rate: 5, commission_amount: 5000, sale_date: "2026-12-02", status: "approved", created_at: now },
      { id: "x3", staff_id: "s2", client_name: "Green Mart", product: "POS + inventory", amount: 180000, commission_rate: 5, commission_amount: 9000, sale_date: "2026-12-01", status: "approved", created_at: now },
      { id: "x4", staff_id: "a2", client_name: "City Hospital", product: "Clinic system", amount: 400000, commission_rate: 0, commission_amount: 0, sale_date: "2026-12-01", status: "approved", created_at: now },
    ],
    payments: [
      { id: "p1", staff_id: A, period: month, pay_type: "share", share_percent: 20, share_amount: 136000, sales_count: 3, sales_total: 680000, commission_total: 0, bonus: 0, deductions: 0, net_amount: 136000, status: "paid", paid_on: today, reference: "BOC991" },
      { id: "p2", staff_id: "a2", period: month, pay_type: "share", share_percent: 20, share_amount: 136000, sales_count: 3, sales_total: 680000, commission_total: 0, bonus: 0, deductions: 0, net_amount: 136000, status: "pending" },
      { id: "p3", staff_id: "a3", period: month, pay_type: "share", share_percent: 20, share_amount: 136000, sales_count: 3, sales_total: 680000, commission_total: 0, bonus: 0, deductions: 0, net_amount: 136000, status: "pending" },
      { id: "p4", staff_id: S, period: month, pay_type: "commission", sales_count: 1, sales_total: 100000, commission_total: 5000, share_amount: 0, bonus: 1000, deductions: 0, net_amount: 6000, status: "pending" },
      { id: "p5", staff_id: "s2", period: month, pay_type: "commission", sales_count: 1, sales_total: 180000, commission_total: 9000, share_amount: 0, bonus: 0, deductions: 500, net_amount: 8500, status: "pending" },
    ],
    attendance: [
      { id: "at1", staff_id: S, work_date: today, check_in: now, check_out: null },
      { id: "at2", staff_id: "s2", work_date: today, check_in: now, check_out: now, note: "Left early for client visit" },
    ],
    leave_requests: [
      { id: "l1", staff_id: S, leave_type: "sick", start_date: "2026-12-10", end_date: "2026-12-11", days: 2, reason: "Fever", status: "pending", created_at: now },
    ],
    announcements: [
      { id: "an1", title: "Office closed on 25th", body: "Merry Christmas!\nSee you on the 26th.", pinned: true, created_by: A, created_at: now },
    ],
    documents: [
      { id: "d1", staff_id: S, title: "Employment contract", doc_type: "contract", file_path: "s1/c.pdf", file_name: "contract.pdf", size_bytes: 245000, uploaded_by: A, created_at: now },
    ],
    activity_log: [
      { id: 1, actor: A, action: "update", entity: "sales", entity_id: "x2", details: { client_name: "ABC Pvt Ltd", amount: 100000, status: "approved", staff_id: S }, created_at: now },
    ],
    notifications: [
      { id: "n1", user_id: S, title: "New task", body: "Sell 5 school systems", link: "#/tasks", created_at: now },
      { id: "n2", user_id: A, title: "Payment marked paid", body: "Ravindu paid Kasun Silva LKR 6,000.00 for December 2026", link: "#/payroll", created_at: now },
    ],
    push_subscriptions: [],
  };
  const meId = role === "admin" ? A : S;
  const visible = (t) => role === "admin" || ["announcements", "job_roles", "profiles"].includes(t)
    ? DB[t] || [] : (DB[t] || []).filter((r) => [r.staff_id, r.assigned_to, r.user_id].includes(meId));
  function builder(t) {
    let filters = [], op = "select", payload = null, single = false, head = false, lim = null;
    const b = {
      select(_c, o) { if (o?.head) head = true; return b; },
      insert(p) { op = "insert"; payload = p; return b; }, update(p) { op = "update"; payload = p; return b; }, delete() { op = "delete"; return b; },
      eq(k, v) { filters.push((r) => r[k] === v); return b; }, neq(k, v) { filters.push((r) => r[k] !== v); return b; },
      gte(k, v) { filters.push((r) => r[k] == null || r[k] >= v); return b; }, gt() { return b; },
      lt(k, v) { filters.push((r) => r[k] == null || r[k] < v); return b; }, lte(k, v) { filters.push((r) => r[k] == null || r[k] <= v); return b; },
      is(k, v) { filters.push((r) => (r[k] ?? null) === v); return b; }, in(k, v) { filters.push((r) => v.includes(r[k])); return b; },
      or() { return b; }, order() { return b; }, limit(n) { lim = n; return b; }, range() { return b; },
      maybeSingle() { single = true; return b; }, single() { single = true; return b; },
      then(res, rej) {
        let data = visible(t).filter((r) => filters.every((f) => f(r)));
        window.__ops.push(op + " " + t + (op === "delete" ? " " + data.map((r) => r.id).join(",") : ""));
        if (op === "update") { data.forEach((r) => Object.assign(r, payload)); window.__ops.push("payload " + t + " " + JSON.stringify(payload)); }
        if (op === "delete") DB[t] = DB[t].filter((r) => !data.includes(r));
        if (lim) data = data.slice(0, lim);
        return Promise.resolve({ data: head ? null : single ? data[0] ?? null : data, error: null, count: data.length }).then(res, rej);
      },
    };
    return b;
  }
  const summary = () => DB.profiles.filter((p) => p.role === "staff" && (role === "admin" || p.id === meId)).map((p, i) => ({
    staff_id: p.id, full_name: p.full_name, job_title: p.position, status: p.status,
    tasks_total: [2, 1, 1][i], tasks_done: [0, 0, 1][i], avg_progress: [20, 90, 100][i], hours_logged: [6, 5, 0][i], log_entries: 1,
    sales_count: [1, 1, 0][i], sales_total: [100000, 180000, 0][i], commission: [5000, 9000, 0][i], pending_sales: [1, 0, 0][i],
    days_present: [2, 1, 0][i], leave_days: [2, 0, 0][i] }));
  const split = [{ sales_count: 3, sales_total: 680000, partner_shares: 408000, company_gross: 272000, commissions: 14000, company_keeps: 258000 }];
  window.__ops = [];
  window.supabase = { createClient: () => ({
    from: builder,
    rpc: (fn) => { window.__ops.push("rpc " + fn); return Promise.resolve({ data: fn === "monthly_summary" ? summary() : fn === "company_split" ? (role === "admin" ? split : []) : null, error: null }); },
    functions: { invoke: async () => ({ data: {}, error: null }) },
    auth: {
      onAuthStateChange(cb) { setTimeout(() => cb("INITIAL_SESSION", { user: { id: meId } }), 0); return { data: { subscription: {} } }; },
      getSession: async () => ({ data: { session: { user: { id: meId } } } }),
      signOut: async () => ({}), updateUser: async () => ({ data: {}, error: null }),
    },
    storage: { from: (bucket) => ({
      createSignedUrl: async () => ({ data: { signedUrl: "about:blank" }, error: null }),
      upload: async (path, blob) => { window.__ops.push(`upload ${bucket} ${path}`); window.__lastBlob = blob; return { error: null }; },
      getPublicUrl: () => ({ data: { publicUrl: window.__lastBlob ? URL.createObjectURL(window.__lastBlob) : "about:blank" } }),
      remove: async (paths) => { window.__ops.push(`remove ${bucket} ${paths}`); return { error: null }; },
    }) },
    channel: (name) => { const ch = { on: (_t, _f, cb) => { window.__live = cb; return ch; }, subscribe: () => { window.__ops.push("subscribe " + name); return ch; } }; return ch; },
    removeChannel: () => {},
  }) };
})();
