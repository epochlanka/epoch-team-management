/* =====================================================================
   EPOCH Team Management Tool — front-end (Supabase + vanilla JS)
   ===================================================================== */
(() => {
  "use strict";

  const CFG = window.EPOCH_CONFIG || {};

  // ------------------------------------------------------------------
  // Helpers
  // ------------------------------------------------------------------
  const $ = (s, root = document) => root.querySelector(s);
  const $$ = (s, root = document) => [...root.querySelectorAll(s)];
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const money = (n) => `${CFG.currency || "LKR"} ${Number(n || 0).toLocaleString("en-LK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const todayISO = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
  const monthStart = (iso) => iso.slice(0, 7) + "-01";
  const nextMonth = (p) => { const [y, m] = p.split("-").map(Number); return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10); };
  const monthLabel = (p) => new Date(p + "T00:00").toLocaleDateString("en-GB", { month: "long", year: "numeric" });
  const fmtDate = (d) => d ? new Date(d.length > 10 ? d : d + "T00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—";
  const fmtDateTime = (d) => d ? new Date(d).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";
  const COLORS = ["#2f5bea", "#12a150", "#c27803", "#9b3fd1", "#d6336c", "#0b8fa8", "#5c7cfa", "#e8590c"];
  const colorFor = (id = "") => COLORS[[...id].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];
  const initials = (n) => (n || "?").trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
  const avatar = (p) => p?.avatar_url
    ? `<img class="avatar" src="${esc(p.avatar_url)}" alt="" loading="lazy" />`
    : `<span class="avatar" style="background:${colorFor(p?.id)}">${esc(initials(p?.full_name || p?.email))}</span>`;
  const person = (p, sub) => p
    ? `<div class="person">${avatar(p)}<div><div>${esc(p.full_name || p.email)}</div>${sub !== undefined ? `<div class="sub">${esc(sub)}</div>` : ""}</div></div>`
    : `<span class="muted">Unassigned</span>`;
  const pill = (text, color) => `<span class="pill ${color}">${esc(text)}</span>`;
  const progressBar = (n) => `<div class="progress"><div class="track"><div class="fill ${n >= 100 ? "done" : ""}" style="width:${Math.min(100, n || 0)}%"></div></div><span>${Math.round(n || 0)}%</span></div>`;

  const TASK_STATUS = { todo: ["To do", "gray"], in_progress: ["In progress", "blue"], review: ["In review", "amber"], done: ["Done", "green"] };
  const PRIORITY = { high: ["High", "red"], medium: ["Medium", "amber"], low: ["Low", "gray"] };
  const SALE_STATUS = { pending: ["Pending", "amber"], approved: ["Approved", "green"], rejected: ["Rejected", "red"] };
  const PAY_STATUS = { pending: ["Pending", "amber"], paid: ["Paid", "green"] };
  const USER_STATUS = { pending: ["Awaiting approval", "amber"], active: ["Active", "green"], inactive: ["Inactive", "gray"] };
  const plural = (n, word) => `${n} ${word}${Number(n) === 1 ? "" : "s"}`;
  const statusPill = (map, key) => pill(...(map[key] || [key, "gray"]));

  function toast(msg, isError = false) {
    const t = $("#toast");
    t.textContent = msg;
    t.className = "show" + (isError ? " error" : "");
    clearTimeout(toast.t);
    toast.t = setTimeout(() => (t.className = ""), isError ? 5000 : 2600);
  }

  // Run a Supabase query; show + throw on error.
  async function q(promise) {
    const { data, error } = await promise;
    if (error) { toast(error.message, true); throw error; }
    return data;
  }

  // ------------------------------------------------------------------
  // Setup check
  // ------------------------------------------------------------------
  if (!window.supabase || !CFG.supabaseUrl || CFG.supabaseUrl.startsWith("YOUR_")) {
    $("#auth").classList.remove("hidden");
    $$(".auth-card").forEach((c) => c.classList.add("hidden"));
    $("#auth-message").classList.remove("hidden");
    $("#auth-message-title").textContent = "Setup needed";
    $("#auth-message-text").innerHTML = !window.supabase
      ? "Could not load the Supabase library. Check your internet connection."
      : "Open <b>js/config.js</b> and enter your Supabase Project URL and publishable key. See README.md.";
    $("#auth-message-btn").classList.add("hidden");
    return;
  }

  const sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey);
  let me = null;            // my profile
  let people = {};          // id -> profile (admins see all, staff see themselves)
  let period = monthStart(todayISO());
  let recovering = false;

  const isAdmin = () => me?.role === "admin";
  const activePeople = () => Object.values(people).filter((p) => p.status === "active").sort((a, b) => (a.full_name || "").localeCompare(b.full_name || ""));
  const staffOptions = () => activePeople().map((p) => [p.id, `${p.full_name || p.email}${p.role === "admin" ? " (admin)" : ""}`]);

  // ------------------------------------------------------------------
  // Modal form
  // ------------------------------------------------------------------
  const modal = $("#modal");
  let modalCfg = null;

  function openForm(cfg) {
    modalCfg = cfg;
    $("#modal-title").textContent = cfg.title;
    $("#modal-submit").textContent = cfg.submit || "Save";
    $("#modal-submit").disabled = false;
    $("#modal-body").innerHTML = cfg.fields.map(fieldHTML).join("");
    const dangerBtn = $("#modal-danger");
    dangerBtn.hidden = !cfg.danger;
    if (cfg.danger) dangerBtn.textContent = cfg.danger.label;
    modal.showModal();
    if (cfg.onInput) cfg.onInput($("#modal-form"));
    $("#modal-body").querySelector("input:not([type=hidden]), select, textarea")?.focus();
  }

  function fieldHTML(f) {
    if (f.type === "note") return `<div class="note" ${f.id ? `id="${f.id}"` : ""}>${f.html}</div>`;
    const v = f.value ?? "";
    const attrs = `name="${f.name}" ${f.required ? "required" : ""} ${f.min !== undefined ? `min="${f.min}"` : ""} ${f.max !== undefined ? `max="${f.max}"` : ""} ${f.step ? `step="${f.step}"` : ""} ${f.placeholder ? `placeholder="${esc(f.placeholder)}"` : ""}`;
    let input;
    if (f.type === "select") {
      input = `<select ${attrs}>${f.blank !== undefined ? `<option value="">${esc(f.blank)}</option>` : ""}${f.options.map(([val, lab]) => `<option value="${esc(val)}" ${String(val) === String(v) ? "selected" : ""}>${esc(lab)}</option>`).join("")}</select>`;
    } else if (f.type === "textarea") {
      input = `<textarea ${attrs}>${esc(v)}</textarea>`;
    } else {
      input = `<input type="${f.type || "text"}" ${attrs} value="${esc(v)}" />`;
    }
    return `<label class="${f.full ? "full" : ""}">${esc(f.label)}${input}</label>`;
  }

  function readForm(form) {
    const out = {};
    for (const el of form.elements) {
      if (!el.name) continue;
      if (el.type === "file") { out[el.name] = el.files[0] || null; continue; }
      let v = el.type === "password" ? el.value : el.value.trim();
      if (v === "") v = null;
      else if (el.type === "number") v = Number(v);
      else if (el.type === "month") v = v + "-01";
      out[el.name] = v;
    }
    return out;
  }

  $$("[data-close]").forEach((b) => b.addEventListener("click", () => modal.close()));
  $("#modal-form").addEventListener("input", (e) => modalCfg?.onInput?.(e.currentTarget));
  $("#modal-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("#modal-submit");
    btn.disabled = true;
    try {
      await modalCfg.onSubmit(readForm(e.target));
      modal.close();
    } catch (err) {
      console.error(err);
    } finally { btn.disabled = false; }
  });
  $("#modal-danger").addEventListener("click", async () => {
    if (!modalCfg?.danger) return;
    if (!confirm(modalCfg.danger.confirm || "Are you sure?")) return;
    try { await modalCfg.danger.onClick(); modal.close(); } catch (err) { console.error(err); }
  });

  // ------------------------------------------------------------------
  // Auth
  // ------------------------------------------------------------------
  const redirectURL = () => location.protocol.startsWith("http") ? location.origin + location.pathname : undefined;

  function showAuth(which, title, text) {
    $("#app").classList.add("hidden");
    $("#auth").classList.remove("hidden");
    $$(".auth-card").forEach((c) => c.classList.add("hidden"));
    if (which === "message") {
      $("#auth-message-title").textContent = title;
      $("#auth-message-text").textContent = text;
      $("#auth-message").classList.remove("hidden");
    } else {
      $(`#${which}-form`).classList.remove("hidden");
    }
  }

  $$("[data-auth]").forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); showAuth(a.dataset.auth); }));
  $("#auth-message-btn").addEventListener("click", () => sb.auth.signOut());
  $("#logout").addEventListener("click", async () => {
    await unlinkThisDevice().catch(() => {});  // stop sending this person's notifications to this phone
    sb.auth.signOut();
  });

  async function withBusy(form, fn) {
    const btn = form.querySelector("button[type=submit]");
    btn.disabled = true;
    try { await fn(Object.fromEntries(new FormData(form))); } finally { btn.disabled = false; }
  }

  $("#login-form").addEventListener("submit", (e) => {
    e.preventDefault();
    withBusy(e.target, async ({ email, password }) => {
      const { error } = await sb.auth.signInWithPassword({ email: email.trim(), password });
      if (error) toast(error.message === "Invalid login credentials" ? "Incorrect email or password" : error.message, true);
    });
  });

  $("#forgot-form").addEventListener("submit", (e) => {
    e.preventDefault();
    withBusy(e.target, async ({ email }) => {
      const { error } = await sb.auth.resetPasswordForEmail(email.trim(), { redirectTo: redirectURL() });
      if (error) return toast(error.message, true);
      showAuth("message", "Check your email", "If an account exists for that address, a password reset link is on its way.");
    });
  });

  sb.auth.onAuthStateChange((event, session) => {
    // Defer: Supabase recommends not awaiting other calls inside this callback.
    setTimeout(() => {
      if (event === "PASSWORD_RECOVERY") recovering = true;
      if (event === "SIGNED_OUT" || !session) { stopLive(); me = null; people = {}; showAuth("login"); return; }
      if (["INITIAL_SESSION", "SIGNED_IN", "PASSWORD_RECOVERY"].includes(event) && me?.id !== session.user.id) boot(session);
    }, 0);
  });

  async function boot(session) {
    const { data: profile, error } = await sb.from("profiles").select("*").eq("id", session.user.id).maybeSingle();
    if (error || !profile) return showAuth("message", "Account not found", error?.message || "Your profile could not be loaded. Contact an EPOCH admin.");
    if (profile.status === "pending") return showAuth("message", "Waiting for approval", `Hi ${profile.full_name || ""}! Your account has been created. An EPOCH admin needs to approve it before you can start.`);
    if (profile.status === "inactive") return showAuth("message", "Account disabled", "Your account is not active. Please contact an EPOCH admin.");
    me = profile;
    await loadPeople();
    renderShell();
    route();
    loadNotifications();
    syncPush();
    startLive();
    openNotificationFromURL();
    if (recovering) { recovering = false; changePassword(true); }
  }

  let jobRoles = [];
  async function loadJobRoles() {
    jobRoles = await q(sb.from("job_roles").select("*").order("name"));
    return jobRoles;
  }
  const jobRoleOptions = () => jobRoles.map((r) => [r.id, r.name]);

  // Calls the admin-users server function (creates logins, sets passwords)
  async function accountsAPI(body) {
    const { data, error } = await sb.functions.invoke("admin-users", { body });
    if (error) {
      let msg = error.message;
      try { msg = (await error.context.json()).error || msg; } catch (_) {}
      toast(msg, true);
      throw new Error(msg);
    }
    return data;
  }

  const genPassword = () => {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
    const a = new Uint32Array(10); crypto.getRandomValues(a);
    return [...a].map((n) => chars[n % chars.length]).join("");
  };

  function showLogin(name, email, password) {
    openForm({
      title: "Login details", submit: "Done",
      fields: [{ type: "note", html: `Give these to <b>${esc(name)}</b>. They sign in at <b>${esc(location.origin + location.pathname)}</b> and can change the password from <b>My Profile</b>.
        <div class="login-box"><div><span>Email</span><b>${esc(email)}</b></div><div><span>Password</span><b>${esc(password)}</b></div></div>
        <button type="button" class="btn sm" id="copy-login">Copy</button>` }],
      onSubmit: async () => {},
    });
    $("#modal-danger").hidden = true;
    $("#copy-login").onclick = async () => {
      try { await navigator.clipboard.writeText(`EPOCH Team Management\n${location.origin + location.pathname}\nEmail: ${email}\nPassword: ${password}`); toast("Copied"); }
      catch (_) { toast("Couldn't copy. Please note it down.", true); }
    };
  }

  async function loadPeople() {
    const rows = await q(sb.from("profiles").select("*").order("full_name"));
    people = Object.fromEntries(rows.map((p) => [p.id, p]));
    if (people[me.id]) me = people[me.id];
  }

  // ------------------------------------------------------------------
  // Shell & routing
  // ------------------------------------------------------------------
  const NAV = {
    admin: [
      ["Overview"], ["dashboard", "Dashboard", "▦"], ["announcements", "Announcements", "✱"], ["chat", "Team Chat", "✉"], ["staff", "Staff", "◉"],
      ["Work"], ["tasks", "Monthly Tasks", "✓"], ["logs", "Work Logs", "✎"], ["attendance", "Attendance", "◷"], ["leave", "Leave", "☂"],
      ["Money"], ["sales", "Sales & Commission", "◆"], ["owed", "Remaining Payments", "¤"], ["payroll", "Payroll", "₨"],
      ["System"], ["documents", "Documents", "▤"], ["activity", "Activity Log", "↺"], ["profile", "My Profile", "☺"],
    ],
    staff: [
      ["dashboard", "My Dashboard", "▦"], ["chat", "Team Chat", "✉"], ["announcements", "Announcements", "✱"], ["attendance", "Attendance", "◷"],
      ["tasks", "My Tasks", "✓"], ["logs", "Work Log", "✎"], ["leave", "Leave", "☂"],
      ["sales", "My Sales", "◆"], ["payments", "My Payments", "₨"], ["documents", "My Documents", "▤"], ["profile", "My Profile", "☺"],
    ],
  };
  const TITLES = {
    dashboard: ["Dashboard", "Team progress for the selected month"],
    staff: ["Staff", "Add team members, job roles and commission rates"],
    tasks: ["Monthly Tasks", "Tasks assigned for the selected month"],
    logs: ["Work Logs", "Daily updates of what everyone is working on"],
    sales: ["Sales & Commission", "Sales recorded by staff. Approved sales earn commission"],
    payroll: ["Payroll", "Partner shares and sales commission"],
    owed: ["Remaining Payments", "Sales that clients haven't fully paid yet, and payments received"],
    payments: ["My Payments", "Your monthly payslips"],
    activity: ["Activity Log", "Who changed what, and when"],
    profile: ["My Profile", "Your details and password"],
    announcements: ["Announcements", "News and notices for the whole team"],
    chat: ["Team Chat", "Channels and private messages for the EPOCH team"],
    attendance: ["Attendance", "Daily check-in and check-out"],
    leave: ["Leave", "Leave requests and approvals"],
    documents: ["Documents", "Contracts, ID copies and other staff files"],
  };
  const MONTH_VIEWS = ["dashboard", "tasks", "logs", "sales", "payroll", "attendance"];

  function renderShell() {
    $("#auth").classList.add("hidden");
    $("#app").classList.remove("hidden");
    $("#me-avatar").outerHTML = `<span id="me-avatar">${avatar(me)}</span>`;
    $("#me-name").textContent = me.full_name || me.email;
    $("#me-role").textContent = isAdmin() ? "Administrator" : me.position;
    $("#nav").innerHTML = NAV[me.role].map(([id, label, ico]) => label === undefined
      ? `<div class="nav-section">${id}</div>`
      : `<a class="nav-link" href="#/${id}" data-view="${id}" title="${label}"><span class="ico">${ico}</span>${label}<span class="badge hidden" data-badge="${id}"></span></a>`).join("");
    $("#month").value = period.slice(0, 7);
    refreshBadges();
  }

  function setBadge(id, n) {
    const b = $(`[data-badge="${id}"]`);
    if (b) { b.textContent = n > 99 ? "99+" : n; b.classList.toggle("hidden", !n); }
  }
  async function refreshBadges() {
    refreshChatBadge();
    if (!isAdmin()) return;
    const pendingStaff = Object.values(people).filter((p) => p.status === "pending").length;
    const { count } = await sb.from("sales").select("id", { count: "exact", head: true }).eq("status", "pending");
    const set = setBadge;
    set("staff", pendingStaff);
    set("sales", count || 0);
    const lv = await sb.from("leave_requests").select("id", { count: "exact", head: true }).eq("status", "pending");
    set("leave", lv.count || 0);
  }

  $("#month").addEventListener("change", (e) => {
    if (!e.target.value) return;
    period = e.target.value + "-01";
    if (document.body.dataset.view === "sales" && VIEWS.sales.f) VIEWS.sales.f.all = false;   // picked a month on Sales: show just that month
    route();
  });
  window.addEventListener("hashchange", () => me && route());

  async function route() {
    const allowed = NAV[me.role].filter((n) => n.length > 1).map((n) => n[0]);
    let [view, param] = (location.hash.replace("#/", "") || "dashboard").split("/");
    if (!allowed.includes(view)) view = "dashboard";
    document.body.dataset.view = view;
    if (view !== "chat") { chatRoom = null; document.body.classList.remove("chat-open"); }
    $$(".nav-link").forEach((a) => a.classList.toggle("active", a.dataset.view === view));
    const [title, sub] = TITLES[view];
    $("#page-title").textContent = view === "dashboard" && !isAdmin() ? `Welcome, ${(me.full_name || "").split(" ")[0] || "there"}` : title;
    const subText = view === "dashboard" && !isAdmin() ? "Your work for the selected month" : sub;
    $("#page-sub").textContent = MONTH_VIEWS.includes(view) ? `${subText} · ${monthLabel(period)}` : subText;
    $("#month-wrap").classList.toggle("hidden", !MONTH_VIEWS.includes(view));
    const content = $("#content");
    if (!(view === "chat" && content.querySelector(".chat"))) content.innerHTML = `<div class="loading">Loading…</div>`;
    document.body.classList.remove("nav-open");
    $("#mobile-title").textContent = $("#page-title").textContent;
    try {
      await VIEWS[view](content, param);
      labelTables(content);
      tidyAlerts(content);
      if (view === "dashboard") pushPrompt(content);
    } catch (err) {
      console.error(err);
      content.innerHTML = `<div class="card"><div class="empty">Something went wrong loading this page.<br><small>${esc(err.message || err)}</small></div></div>`;
    }
  }
  const reload = () => { refreshBadges(); return route(); };

  // Banners: keep the message text together (bold words must not become separate columns)
  function tidyAlerts(root) {
    $$(".alert", root).forEach((a) => {
      if (a.querySelector(":scope > .alert-text") || a.id === "push-prompt") return;
      const msg = document.createElement("div");
      msg.className = "alert-text";
      while (a.firstChild && !(a.firstChild.nodeType === 1 && (a.firstChild.matches(".spacer, .btn")))) msg.append(a.firstChild);
      a.prepend(msg);
      a.querySelector(":scope > .spacer")?.remove();
    });
  }

  // On phones tables show as cards: copy each column heading onto its cells.
  function labelTables(root) {
    $$("table", root).forEach((t) => {
      const heads = $$("thead th", t).map((th) => th.textContent.trim());
      $$("tbody tr, tfoot tr", t).forEach((tr) => {
        let col = 0;
        [...tr.children].forEach((td) => {
          if (heads[col] && !td.hasAttribute("data-label")) td.setAttribute("data-label", heads[col]);
          if (!td.classList.contains("actions") && !td.querySelector(":scope > .v") && td.childNodes.length) {
            const v = document.createElement("div");
            v.className = "v";
            v.append(...td.childNodes);
            td.append(v);
          }
          col += td.colSpan || 1;
        });
      });
    });
  }

  // Mobile menu
  $("#menu-btn").addEventListener("click", () => document.body.classList.add("nav-open"));
  $("#scrim").addEventListener("click", () => document.body.classList.remove("nav-open"));

  const kpi = (label, value, hint = "", cls = "") => `<div class="kpi ${cls}"><div class="label">${label}</div><div class="value">${value}</div>${hint ? `<div class="hint">${hint}</div>` : ""}</div>`;
  const card = (title, body, actions = "") => `<div class="card"><div class="card-head"><h2>${title}</h2><span class="spacer"></span>${actions}</div>${body}</div>`;
  const table = (head, rows, empty, foot = "") => rows.length
    ? `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${rows.join("")}</tbody>${foot}</table></div>`
    : `<div class="empty">${empty}</div>`;
  const range = () => [period, nextMonth(period)];

  // Event delegation for buttons rendered inside a view: data-act="name" data-id="..."
  function bindActions(root, handlers) {
    root.onclick = (e) => {
      const b = e.target.closest("[data-act]");
      if (b && handlers[b.dataset.act]) { e.preventDefault(); handlers[b.dataset.act](b.dataset.id, b); }
    };
  }

  // ------------------------------------------------------------------
  // Views
  // ------------------------------------------------------------------
  const VIEWS = {};

  // ---------- Dashboard ----------
  VIEWS.dashboard = async (el) => isAdmin() ? adminDashboard(el) : staffDashboard(el);

  async function adminDashboard(el) {
    const [from, to] = range();
    const [summary, pending, logs, todayAtt, pendingLeave, anns, owedSales] = await Promise.all([
      q(sb.rpc("monthly_summary", { p_period: period })),
      q(sb.from("sales").select("id").eq("status", "pending")),
      q(sb.from("work_logs").select("*, task:tasks(title)").gte("log_date", from).lt("log_date", to).order("log_date", { ascending: false }).order("created_at", { ascending: false }).limit(8)),
      q(sb.from("attendance").select("staff_id").eq("work_date", todayISO())),
      q(sb.from("leave_requests").select("id").eq("status", "pending")),
      q(sb.from("announcements").select("*").eq("pinned", true).order("created_at", { ascending: false }).limit(2)),
      q(sb.from("sales").select("id, amount, amount_received, balance, status").neq("status", "rejected").gt("balance", 0)),
    ]);
    const sum = (k) => summary.reduce((a, r) => a + Number(r[k] || 0), 0);
    const tasksTotal = sum("tasks_total"), tasksDone = sum("tasks_done");
    const pendingStaff = Object.values(people).filter((p) => p.status === "pending");

    let html = "";
    if (pendingStaff.length) html += `<div class="alert"><b>${pendingStaff.length}</b> new staff account${pendingStaff.length > 1 ? "s are" : " is"} waiting for approval.<span class="spacer"></span><a class="btn sm" href="#/staff">Review</a></div>`;
    if (pendingLeave.length) html += `<div class="alert"><b>${pendingLeave.length}</b> leave request${pendingLeave.length > 1 ? "s are" : " is"} waiting for a decision.<span class="spacer"></span><a class="btn sm" href="#/leave">Review</a></div>`;
    const owedNow = owedSales.filter((s) => owedOf(s) > 0);
    if (owedNow.length) html += `<div class="alert info">Remaining payments from clients: <b>${money(owedNow.reduce((a, s) => a + owedOf(s), 0))}</b> on ${plural(owedNow.length, "sale")}.<span class="spacer"></span><a class="btn sm" href="#/owed">View</a></div>`;
    if (pending.length) html += `<div class="alert"><b>${pending.length}</b> sale${pending.length > 1 ? "s are" : " is"} waiting for approval. Commission is paid only on approved sales.<span class="spacer"></span><a class="btn sm" href="#/sales">Review</a></div>`;

    html += `<div class="kpis">
      ${kpi("Present today", `${new Set(todayAtt.map((a) => a.staff_id).filter((id) => people[id]?.role === "staff")).size} / ${summary.filter((r) => r.status === "active").length}`, "active staff checked in")}
      ${kpi("Tasks completed", `${tasksDone} / ${tasksTotal}`, tasksTotal ? `${Math.round((tasksDone / tasksTotal) * 100)}% completion` : "No tasks this month")}
      ${kpi("Hours logged", sum("hours_logged").toLocaleString(), `${sum("log_entries")} work log entries`)}
      ${kpi("Approved sales", money(sum("sales_total")), `${plural(sum("sales_count"), "sale")}`, "green")}
      ${kpi("Sales commission", money(sum("commission")), "paid from the company's share", "amber")}
    </div>`;

    const rows = summary.map((r) => `<tr>
      <td>${person(people[r.staff_id] || { id: r.staff_id, full_name: r.full_name }, r.job_title)}</td>
      <td>${progressBar(r.avg_progress)}<div class="cell-sub">${r.tasks_done} of ${plural(r.tasks_total, "task")} done</div></td>
      <td>${plural(r.days_present, "day")}${r.leave_days ? ` <span class="pill blue">${r.leave_days}d leave</span>` : ""}<div class="cell-sub">${Number(r.hours_logged)} hours logged</div></td>
      <td class="num">${money(r.sales_total)}<div class="cell-sub">${plural(r.sales_count, "sale")}${r.pending_sales ? ` · <span class="txt-amber">${r.pending_sales} pending</span>` : ""}</div></td>
      <td class="num"><b>${money(r.commission)}</b></td>
    </tr>`);
    html += anns.map((a) => `<div class="alert info">📌 <b>${esc(a.title)}</b> · ${esc(a.body.slice(0, 120))}${a.body.length > 120 ? "…" : ""}<span class="spacer"></span><a class="btn sm" href="#/announcements">Open</a></div>`).join("");
    html += await splitCard();
    html += card("Staff progress", table(
      `<th>Staff member</th><th>Tasks</th><th>Attendance</th><th class="num">Approved sales</th><th class="num">Commission</th>`,
      rows, "No active staff yet. New hires sign up on the login page, and you approve them under Staff."));

    const top = [...summary].filter((r) => Number(r.sales_total) > 0).sort((a, b) => b.sales_total - a.sales_total).slice(0, 5);
    html += `<div class="grid-2">
      ${card("Latest work updates", logs.length ? `<ul class="feed">${logs.map((l) => `<li>${avatar(people[l.staff_id])}<div><b>${esc(people[l.staff_id]?.full_name || "")}</b>${l.task ? ` · <span class="muted">${esc(l.task.title)}</span>` : ""}<div>${esc(l.summary)}</div></div><span class="when">${fmtDate(l.log_date)}${l.hours ? ` · ${l.hours}h` : ""}</span></li>`).join("")}</ul>` : `<div class="empty">No work logged this month.</div>`, `<a class="btn sm" href="#/logs">View all</a>`)}
      ${card("Top sellers", top.length ? `<ul class="feed">${top.map((r, i) => `<li><b>#${i + 1}</b>${avatar(people[r.staff_id])}<div><b>${esc(r.full_name)}</b><div class="muted">${plural(r.sales_count, "sale")} · ${money(r.commission)} commission</div></div><span class="when"><b>${money(r.sales_total)}</b></span></li>`).join("")}</ul>` : `<div class="empty">No approved sales this month.</div>`)}
    </div>`;
    el.innerHTML = html;
  }

  async function staffDashboard(el) {
    const [from, to] = range();
    const [summary, tasks, pays, today, anns] = await Promise.all([
      q(sb.rpc("monthly_summary", { p_period: period })),
      q(sb.from("tasks").select("*").eq("assigned_to", me.id).eq("period", period).order("due_date", { nullsFirst: false })),
      q(sb.from("payments").select("*").eq("staff_id", me.id).order("period", { ascending: false }).limit(1)),
      todayCard(),
      q(sb.from("announcements").select("*").order("pinned", { ascending: false }).order("created_at", { ascending: false }).limit(2)),
    ]);
    const s = summary.find((r) => r.staff_id === me.id) || {};
    let html = today + anns.map((a) => `<div class="alert info">${a.pinned ? "📌 " : ""}<b>${esc(a.title)}</b> · ${esc(a.body.slice(0, 120))}${a.body.length > 120 ? "…" : ""}<span class="spacer"></span><a class="btn sm" href="#/announcements">Open</a></div>`).join("") + `<div class="kpis">
      ${kpi("Tasks completed", `${s.tasks_done || 0} / ${s.tasks_total || 0}`, `Average progress ${Math.round(s.avg_progress || 0)}%`)}
      ${kpi("Days present", s.days_present || 0, `${Number(s.hours_logged || 0)} hours logged${s.leave_days ? ` · ${s.leave_days} leave days` : ""}`)}
      ${kpi("Approved sales", money(s.sales_total), `${plural(s.sales_count || 0, "sale")}${s.pending_sales ? ` · ${s.pending_sales} pending` : ""}`, "green")}
      ${kpi("Commission earned", money(s.commission), `${me.commission_rate}% of approved sales`, "amber")}
    </div>`;
    const open = tasks.filter((t) => t.status !== "done");
    html += `<div class="grid-2">
      ${card("My tasks this month", table(`<th>Task</th><th>Due</th><th>Progress</th>`,
        open.map((t) => `<tr><td><b>${esc(t.title)}</b> ${statusPill(PRIORITY, t.priority)}</td><td class="nowrap">${fmtDate(t.due_date)}</td><td>${progressBar(t.progress)}</td></tr>`),
        tasks.length ? "All tasks for this month are done. Great work!" : "No tasks assigned for this month."), `<a class="btn sm" href="#/tasks">Open tasks</a>`)}
      ${card("Quick actions", `<div class="card-body toolbar">
        <a class="btn primary" href="#/logs" data-act="log">+ Log today's work</a>
        <a class="btn" href="#/sales">+ Record a sale</a>
        <a class="btn" href="#/leave">Request leave</a>
        <a class="btn" href="#/payments">View payslips</a>
      </div>${pays[0] ? `<div class="card-body" style="border-top:1px solid var(--border)"><div class="muted">Latest payment · ${monthLabel(pays[0].period)}</div><div style="font-size:22px;font-weight:700;margin:6px 0">${money(pays[0].net_amount)}</div>${statusPill(PAY_STATUS, pays[0].status)}</div>` : ""}`)}
    </div>`;
    el.innerHTML = html;
    startClock(el);
    bindActions(el, { ...attendanceActions, log: () => { location.hash = "#/logs"; setTimeout(() => logForm(), 300); } });
  }

  // ---------- Staff (admin) ----------
  VIEWS.staff = async (el) => {
    await Promise.all([loadPeople(), loadJobRoles()]);
    const filter = VIEWS.staff.filter || "";
    const list = Object.values(people)
      .filter((p) => !filter || p.status === filter)
      .sort((a, b) => (a.status === "pending" ? -1 : 0) - (b.status === "pending" ? -1 : 0) || (a.full_name || "").localeCompare(b.full_name || ""));
    const rows = list.map((p) => `<tr>
      <td>${person(p, p.phone ? `${p.email} · ${p.phone}` : p.email)}</td>
      <td>${esc(p.position)}</td>
      <td>${p.role === "admin" ? pill("Admin", "blue") : pill("Staff", "gray")}</td>
      <td>${statusPill(USER_STATUS, p.status)}</td>
      <td class="num">${p.role === "admin" ? `${Number(p.share_percent)}% share` : Number(p.commission_rate) + "% comm."}</td>
      <td style="white-space:nowrap">${fmtDate(p.joined_on)}</td>
      <td class="actions">${p.status === "pending" ? `<button class="btn sm success" data-act="approve" data-id="${p.id}">Approve</button>` : ""}${p.role === "staff" && p.status !== "pending" ? `<button class="btn sm" data-act="report" data-id="${p.id}">Report</button>` : ""}${p.role === "staff" ? `<button class="btn sm" data-act="password" data-id="${p.id}">Password</button>` : ""}<button class="btn sm" data-act="edit" data-id="${p.id}">Edit</button></td>
    </tr>`);
    el.innerHTML = `<div class="toolbar" style="margin-bottom:12px"><label class="month-picker">Report month <input type="month" id="report-month" value="${period.slice(0, 7)}" /></label></div><div class="alert info"><b>+ Add staff</b> creates a login (email and starting password) for a new team member. Give them the details; they can change the password later. <b>Report</b> prints a person's full monthly report for the month you pick.</div>` +
      card(`Team members (${list.length})`, table(
        `<th>Name</th><th>Position</th><th>Role</th><th>Status</th><th class="num">Pay rate</th><th>Joined</th><th></th>`,
        rows, "No one matches this filter."),
        `<select id="staff-filter" style="width:auto">${[["", "All statuses"], ["pending", "Awaiting approval"], ["active", "Active"], ["inactive", "Inactive"]].map(([v, l]) => `<option value="${v}" ${v === filter ? "selected" : ""}>${l}</option>`).join("")}</select><button class="btn primary" data-act="add">+ Add staff</button>`) +
      card("Job roles", table(
        `<th>Role</th><th>Description</th><th class="num">Default commission</th><th class="num">People</th><th></th>`,
        jobRoles.map((r) => `<tr><td><b>${esc(r.name)}</b></td><td class="text">${esc(r.description || "")}</td><td class="num">${Number(r.default_commission)}%</td>
          <td class="num">${Object.values(people).filter((p) => p.job_role_id === r.id).length}</td>
          <td class="actions"><button class="btn sm" data-act="editrole" data-id="${r.id}">Edit</button></td></tr>`),
        "No job roles yet. Add one, e.g. Sales Assistant."),
        `<button class="btn" data-act="addrole">+ New role</button>`);
    $("#staff-filter").onchange = (e) => { VIEWS.staff.filter = e.target.value; route(); };
    $("#report-month").onchange = (e) => { if (e.target.value) period = e.target.value + "-01"; $("#month").value = period.slice(0, 7); };
    bindActions(el, {
      approve: async (id) => {
        await q(sb.from("profiles").update({ status: "active", joined_on: todayISO() }).eq("id", id));
        toast(`${people[id].full_name || "Staff member"} approved`); reload();
      },
      edit: (id) => editPerson(people[id]),
      report: (id) => printStaffReport(id),
      add: () => addPerson(),
      password: (id) => setPassword(people[id]),
      addrole: () => jobRoleForm(),
      editrole: (id) => jobRoleForm(jobRoles.find((r) => r.id === id)),
    });
  };

  function editPerson(p) {
    const self = p.id === me.id;
    const fields = [
      { name: "full_name", label: "Full name", value: p.full_name, required: true },
      { name: "phone", label: "Phone", value: p.phone },
      p.role === "admin" || !jobRoles.length
        ? { name: "position", label: "Position", value: p.position, required: true, placeholder: "e.g. Sales Assistant" }
        : { name: "job_role_id", label: "Job role", type: "select", value: p.job_role_id, blank: "— Choose —", options: jobRoleOptions(), required: true },
      p.role === "admin"
        ? { name: "share_percent", label: "Partner share (%) of all sales", type: "number", value: p.share_percent, min: 0, max: 100, step: "0.01", required: true }
        : { name: "commission_rate", label: "Commission rate (%) on own sales", type: "number", value: p.commission_rate, min: 0, max: 100, step: "0.01", required: true },
    ];
    if (!self) fields.push(
      { name: "role", label: "Role", type: "select", value: p.role, options: [["staff", "Staff"], ["admin", "Admin"]] },
      { name: "status", label: "Status", type: "select", value: p.status, options: [["pending", "Awaiting approval"], ["active", "Active"], ["inactive", "Inactive (no access)"]] },
    );
    fields.push(
      { name: "joined_on", label: "Joined on", type: "date", value: p.joined_on },
      { name: "bank_name", label: "Bank & branch", value: p.bank_name },
      { name: "bank_account", label: "Account number", value: p.bank_account, full: true },
      { type: "note", html: p.role === "admin"
        ? (self ? "" : "To remove a partner, first set their partner share to 0%. ") + "Partners share all approved sales. The company gets whatever the partners don't (e.g. 3 × 20% → company 40%). Sales assistants' commission is paid from the company's part."
        : "Changing the commission rate affects <b>new</b> sales only. Sales already recorded keep the rate they were recorded with." },
    );
    const partner = p.role === "admin" && Number(p.share_percent) > 0;
    openForm({
      title: `Edit ${p.full_name || p.email}`, fields,
      danger: !self && !partner && {
        label: "Remove",
        confirm: `Remove ${p.full_name || p.email}?\n\nIf they have no sales or payments, their account and everything about them (attendance, leave, work logs, documents) is deleted.\n\nIf they do, their sales and payslips are kept for your records and they can no longer sign in.`,
        onClick: async () => {
          const r = await accountsAPI({ action: "remove", user_id: p.id });
          toast(r.mode === "deleted" ? `${p.full_name || "Account"} removed` : `${p.full_name || "Account"} can no longer sign in. Their sales and payslips are kept.`);
          VIEWS.staff.filter = ""; await loadPeople(); reload();
        },
      },
      onSubmit: async (d) => {
        if (p.status === "inactive" && d.status === "active") await accountsAPI({ action: "restore", user_id: p.id });
        await q(sb.from("profiles").update(d).eq("id", p.id));
        toast("Saved"); await loadPeople(); reload();
      },
    });
  }

  function addPerson() {
    const password = genPassword();
    const sales = jobRoles.find((r) => /sales/i.test(r.name)) || jobRoles[0];
    let lastJob = sales?.id || "";
    openForm({
      title: "Add staff member", submit: "Create login",
      fields: [
        { name: "full_name", label: "Full name", required: true },
        { name: "phone", label: "Phone", type: "tel" },
        { name: "email", label: "Email (used to sign in)", type: "email", required: true, full: true },
        { name: "role", label: "Access", type: "select", value: "staff", options: [["staff", "Staff"], ["admin", "Admin (full access)"]] },
        { name: "job_role_id", label: "Job role", type: "select", value: lastJob, blank: "— None —", options: jobRoleOptions() },
        { name: "commission_rate", label: "Commission rate (%)", type: "number", value: sales ? Number(sales.default_commission) : 0, min: 0, max: 100, step: "0.01" },
        { name: "password", label: "Starting password", value: password, required: true, min: 8 },
        { type: "note", html: "Admins added here get full access but <b>no partner share</b>. Partner shares are set on the Staff page." },
      ],
      onInput: (form) => {
        const job = form.elements.job_role_id.value;
        if (job !== lastJob) {
          lastJob = job;
          const r = jobRoles.find((x) => x.id === job);
          if (r) form.elements.commission_rate.value = Number(r.default_commission);
        }
        const admin = form.elements.role.value === "admin";
        form.elements.commission_rate.closest("label").hidden = admin;
      },
      onSubmit: async (d) => {
        if ((d.password || "").length < 8) { toast("The password must be at least 8 characters", true); throw new Error("short"); }
        await accountsAPI({ action: "create", ...d, commission_rate: d.role === "admin" ? 0 : d.commission_rate });
        await loadPeople();
        setTimeout(() => showLogin(d.full_name, d.email.toLowerCase(), d.password), 50);
        reload();
      },
    });
  }

  function setPassword(p) {
    const password = genPassword();
    openForm({
      title: `New password for ${p.full_name || p.email}`, submit: "Set password",
      fields: [
        { name: "password", label: "New password", value: password, required: true, full: true },
        { type: "note", html: "Use this when a staff member forgets their password. Their old password stops working." },
      ],
      onSubmit: async (d) => {
        if ((d.password || "").length < 8) { toast("The password must be at least 8 characters", true); throw new Error("short"); }
        await accountsAPI({ action: "set_password", user_id: p.id, password: d.password });
        setTimeout(() => showLogin(p.full_name, p.email, d.password), 50);
      },
    });
  }

  function jobRoleForm(r) {
    openForm({
      title: r ? `Edit ${r.name}` : "New job role", submit: r ? "Save" : "Add role",
      fields: [
        { name: "name", label: "Role name", value: r?.name, required: true, placeholder: "e.g. Sales Assistant", full: true },
        { name: "default_commission", label: "Default commission (%)", type: "number", value: r ? Number(r.default_commission) : 0, min: 0, max: 100, step: "0.01", required: true },
        { name: "description", label: "Description", type: "textarea", value: r?.description, full: true },
        { type: "note", html: "The default commission fills in when you add someone with this role. You can still change each person's rate. Renaming a role updates everyone's position." },
      ],
      danger: r && { label: "Delete", confirm: `Delete the "${r.name}" role? People with this role keep their position text.`,
        onClick: async () => { await q(sb.from("job_roles").delete().eq("id", r.id)); toast("Role deleted"); reload(); } },
      onSubmit: async (d) => {
        if (r) await q(sb.from("job_roles").update(d).eq("id", r.id));
        else await q(sb.from("job_roles").insert(d));
        toast(r ? "Saved" : "Role added"); await loadPeople(); reload();
      },
    });
  }

  // ---------- Tasks ----------
  VIEWS.tasks = async (el) => {
    const f = VIEWS.tasks.f || (VIEWS.tasks.f = { staff: "", status: "" });
    let query = sb.from("tasks").select("*").eq("period", period).order("status").order("due_date", { nullsFirst: false });
    if (!isAdmin()) query = query.eq("assigned_to", me.id);
    else if (f.staff) query = query.eq("assigned_to", f.staff);
    if (f.status) query = query.eq("status", f.status);
    const tasks = await q(query);
    const prio = { high: 0, medium: 1, low: 2 };
    const order = { in_progress: 0, review: 1, todo: 2, done: 3 };
    tasks.sort((a, b) => order[a.status] - order[b.status] || prio[a.priority] - prio[b.priority]);

    const overdue = (t) => t.due_date && t.status !== "done" && t.due_date < todayISO();
    const rows = tasks.map((t) => `<tr>
      <td><b>${esc(t.title)}</b>${t.description ? `<div class="muted" style="font-size:12.5px;max-width:380px">${esc(t.description)}</div>` : ""}</td>
      ${isAdmin() ? `<td>${person(people[t.assigned_to])}</td>` : ""}
      <td>${statusPill(PRIORITY, t.priority)}</td>
      <td class="nowrap">${fmtDate(t.due_date)}${overdue(t) ? `<div><span class="pill red">Overdue</span></div>` : ""}</td>
      <td>${statusPill(TASK_STATUS, t.status)}</td>
      <td>${progressBar(t.progress)}</td>
      <td class="actions"><button class="btn sm" data-act="${isAdmin() ? "edit" : "update"}" data-id="${t.id}">${isAdmin() ? "Edit" : "Update"}</button></td>
    </tr>`);

    const filters = `${isAdmin() ? `<select data-filter="staff"><option value="">All staff</option>${staffOptions().map(([v, l]) => `<option value="${v}" ${v === f.staff ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>` : ""}
      <select data-filter="status"><option value="">All statuses</option>${Object.entries(TASK_STATUS).map(([v, [l]]) => `<option value="${v}" ${v === f.status ? "selected" : ""}>${l}</option>`).join("")}</select>
      ${isAdmin() ? `<button class="btn primary" data-act="new">+ New task</button>` : ""}`;
    const done = tasks.filter((t) => t.status === "done").length;
    el.innerHTML = `<div class="kpis">
        ${kpi("Total tasks", tasks.length)}
        ${kpi("Completed", done, "", "green")}
        ${kpi("In progress", tasks.filter((t) => t.status === "in_progress" || t.status === "review").length)}
        ${kpi("Overdue", tasks.filter(overdue).length, "", tasks.some(overdue) ? "amber" : "")}
      </div>` +
      card("Tasks", table(`<th>Task</th>${isAdmin() ? "<th>Assigned to</th>" : ""}<th>Priority</th><th>Due</th><th>Status</th><th>Progress</th><th></th>`,
        rows, isAdmin() ? "No tasks for this month yet. Click “+ New task” to assign one." : "No tasks assigned to you this month."), `<div class="toolbar">${filters}</div>`);
    $$("[data-filter]", el).forEach((s) => (s.onchange = () => { f[s.dataset.filter] = s.value; route(); }));
    bindActions(el, {
      new: () => taskForm(),
      edit: (id) => taskForm(tasks.find((t) => t.id === id)),
      update: (id) => taskUpdateForm(tasks.find((t) => t.id === id)),
    });
  };

  function taskForm(t = {}) {
    const isNew = !t.id;
    openForm({
      title: isNew ? "New task" : "Edit task",
      fields: [
        { name: "title", label: "Task title", value: t.title, required: true, full: true },
        { name: "description", label: "Description / target", type: "textarea", value: t.description, full: true },
        { name: "assigned_to", label: "Assign to", type: "select", value: t.assigned_to, options: staffOptions(), blank: "Unassigned" },
        { name: "period", label: "Month", type: "month", value: (t.period || period).slice(0, 7), required: true },
        { name: "priority", label: "Priority", type: "select", value: t.priority || "medium", options: Object.entries(PRIORITY).map(([v, [l]]) => [v, l]) },
        { name: "due_date", label: "Due date", type: "date", value: t.due_date },
        { name: "status", label: "Status", type: "select", value: t.status || "todo", options: Object.entries(TASK_STATUS).map(([v, [l]]) => [v, l]) },
        { name: "progress", label: "Progress (%)", type: "number", value: t.progress ?? 0, min: 0, max: 100 },
      ],
      onSubmit: async (d) => {
        d.progress = d.progress ?? 0;
        if (isNew) await q(sb.from("tasks").insert(d));
        else await q(sb.from("tasks").update(d).eq("id", t.id));
        toast(isNew ? "Task created" : "Task updated"); route();
      },
      danger: isNew ? null : { label: "Delete task", confirm: "Delete this task?", onClick: async () => { await q(sb.from("tasks").delete().eq("id", t.id)); toast("Task deleted"); route(); } },
    });
  }

  function taskUpdateForm(t) {
    openForm({
      title: t.title,
      fields: [
        { type: "note", html: esc(t.description || "No description.") + (t.due_date ? `<br><b>Due:</b> ${fmtDate(t.due_date)}` : "") },
        { name: "status", label: "Status", type: "select", value: t.status, options: Object.entries(TASK_STATUS).map(([v, [l]]) => [v, l]) },
        { name: "progress", label: "Progress (%)", type: "number", value: t.progress, min: 0, max: 100 },
        { name: "summary", label: "What did you do? (adds to your work log)", type: "textarea", full: true, placeholder: "Optional" },
        { name: "hours", label: "Hours spent", type: "number", min: 0, max: 24, step: "0.5" },
      ],
      submit: "Update",
      onSubmit: async (d) => {
        await q(sb.from("tasks").update({ status: d.status, progress: d.progress ?? 0 }).eq("id", t.id));
        if (d.summary) await q(sb.from("work_logs").insert({ staff_id: me.id, task_id: t.id, summary: d.summary, hours: d.hours, log_date: todayISO() }));
        toast("Task updated"); route();
      },
    });
  }

  // ---------- Work logs ----------
  VIEWS.logs = async (el) => {
    const [from, to] = range();
    const f = VIEWS.logs.f || (VIEWS.logs.f = { staff: "" });
    let query = sb.from("work_logs").select("*, task:tasks(title)").gte("log_date", from).lt("log_date", to)
      .order("log_date", { ascending: false }).order("created_at", { ascending: false });
    if (!isAdmin()) query = query.eq("staff_id", me.id);
    else if (f.staff) query = query.eq("staff_id", f.staff);
    const logs = await q(query);
    const hours = logs.reduce((a, l) => a + Number(l.hours || 0), 0);
    const rows = logs.map((l) => `<tr>
      <td style="white-space:nowrap">${fmtDate(l.log_date)}</td>
      ${isAdmin() ? `<td>${person(people[l.staff_id])}</td>` : ""}
      <td>${l.task ? esc(l.task.title) : `<span class="muted">General</span>`}</td>
      <td class="text" style="max-width:460px">${esc(l.summary)}</td>
      <td class="num">${l.hours ?? "—"}</td>
      <td class="actions">${l.staff_id === me.id ? `<button class="btn sm" data-act="edit" data-id="${l.id}">Edit</button>` : isAdmin() ? `<button class="btn sm danger" data-act="del" data-id="${l.id}">Delete</button>` : ""}</td>
    </tr>`);
    const tools = `${isAdmin() ? `<select data-filter="staff"><option value="">All staff</option>${staffOptions().map(([v, l]) => `<option value="${v}" ${v === f.staff ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>` : ""}
      <button class="btn primary" data-act="new">+ Add entry</button>`;
    el.innerHTML = `<div class="kpis">${kpi("Entries", logs.length)}${kpi("Hours logged", hours.toLocaleString())}${isAdmin() ? kpi("Staff who logged", new Set(logs.map((l) => l.staff_id)).size) : ""}</div>` +
      card("Work log", table(`<th>Date</th>${isAdmin() ? "<th>Staff</th>" : ""}<th>Task</th><th>What was done</th><th class="num">Hours</th><th></th>`,
        rows, "No work logged for this month."), `<div class="toolbar">${tools}</div>`);
    $$("[data-filter]", el).forEach((s) => (s.onchange = () => { f[s.dataset.filter] = s.value; route(); }));
    bindActions(el, {
      new: () => logForm(),
      edit: (id) => logForm(logs.find((l) => l.id === id)),
      del: async (id) => { if (confirm("Delete this log entry?")) { await q(sb.from("work_logs").delete().eq("id", id)); toast("Deleted"); route(); } },
    });
  };

  async function logForm(l = {}) {
    const isNew = !l.id;
    const myTasks = await q(sb.from("tasks").select("id,title").eq("assigned_to", me.id).eq("period", period).order("title"));
    openForm({
      title: isNew ? "Add work log entry" : "Edit work log entry",
      fields: [
        { name: "log_date", label: "Date", type: "date", value: l.log_date || todayISO(), required: true },
        { name: "hours", label: "Hours", type: "number", value: l.hours, min: 0, max: 24, step: "0.5" },
        { name: "task_id", label: "Related task", type: "select", value: l.task_id, options: myTasks.map((t) => [t.id, t.title]), blank: "General / no task", full: true },
        { name: "summary", label: "What did you work on?", type: "textarea", value: l.summary, required: true, full: true },
      ],
      onSubmit: async (d) => {
        if (isNew) await q(sb.from("work_logs").insert({ ...d, staff_id: me.id }));
        else await q(sb.from("work_logs").update(d).eq("id", l.id));
        toast("Saved"); if (location.hash === "#/logs") route(); else location.hash = "#/logs";
      },
      danger: isNew ? null : { label: "Delete", confirm: "Delete this entry?", onClick: async () => { await q(sb.from("work_logs").delete().eq("id", l.id)); toast("Deleted"); route(); } },
    });
  }

  // ---------- Sales ----------
  VIEWS.sales = async (el) => {
    const [from, to] = range();
    const f = VIEWS.sales.f || (VIEWS.sales.f = { staff: "", status: "", all: true });
    let query = sb.from("sales").select("*").order("sale_date", { ascending: false });
    if (!f.all) query = query.gte("sale_date", from).lt("sale_date", to);
    if (!isAdmin()) query = query.eq("staff_id", me.id);
    else if (f.staff) query = query.eq("staff_id", f.staff);
    if (f.status) query = query.eq("status", f.status);
    const sales = await q(query);
    const recsBySale = {};
    if (sales.length) (await q(sb.from("sale_receipts").select("sale_id, amount, received_on").in("sale_id", sales.map((s) => s.id)).order("received_on")))
      .forEach((r) => (recsBySale[r.sale_id] ||= []).push(r));
    // Month is empty: say which months do have sales
    let otherMonths = [];
    if (!f.all && !sales.length) {
      let oq = sb.from("sales").select("sale_date");
      if (!isAdmin()) oq = oq.eq("staff_id", me.id);
      const counts = {};
      (await q(oq)).forEach((x) => { const m = x.sale_date.slice(0, 7); counts[m] = (counts[m] || 0) + 1; });
      otherMonths = Object.entries(counts).sort((a, b) => b[0].localeCompare(a[0]));
    }
    const approved = sales.filter((s) => s.status === "approved");
    const total = (arr, k) => arr.reduce((a, s) => a + Number(s[k]), 0);

    const rows = sales.map((s) => `<tr>
      <td style="white-space:nowrap">${fmtDate(s.sale_date)}</td>
      ${isAdmin() ? `<td>${person(people[s.staff_id])}</td>` : ""}
      <td><b>${esc(s.client_name)}</b><div class="cell-sub">${esc(s.product)}${s.client_contact ? ` · ${esc(s.client_contact)}` : ""}</div></td>
      <td class="num">${money(s.amount)}${owedLine(s, recsBySale[s.id])}</td>
      <td class="num">${money(s.commission_amount)}<div class="muted" style="font-size:12px">${Number(s.commission_rate)}%</div></td>
      <td>${statusPill(SALE_STATUS, s.status)}${s.review_note ? `<div class="muted" style="font-size:12px">${esc(s.review_note)}</div>` : ""}</td>
      <td class="actions">${isAdmin()
        ? (s.status === "pending" ? `<button class="btn sm success" data-act="approve" data-id="${s.id}">Approve</button><button class="btn sm danger" data-act="reject" data-id="${s.id}">Reject</button>` : "") + (s.status !== "rejected" ? (owedOf(s) > 0 ? `<button class="btn sm success" data-act="money" data-id="${s.id}">Add payment</button>` : `<button class="btn sm" data-act="money" data-id="${s.id}">Payments</button>`) : "") + `<button class="btn sm" data-act="edit" data-id="${s.id}">Edit</button>`
        : (s.status === "pending" ? `<button class="btn sm danger" data-act="del" data-id="${s.id}">Delete</button>` : "")}</td>
    </tr>`);

    const tools = `<select data-filter="all"><option value="1" ${f.all ? "selected" : ""}>All sales</option><option value="" ${f.all ? "" : "selected"}>Only ${monthLabel(period)}</option></select>
      ${isAdmin() ? `<select data-filter="staff"><option value="">All staff</option>${staffOptions().map(([v, l]) => `<option value="${v}" ${v === f.staff ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>` : ""}
      <select data-filter="status"><option value="">All statuses</option>${Object.entries(SALE_STATUS).map(([v, [l]]) => `<option value="${v}" ${v === f.status ? "selected" : ""}>${l}</option>`).join("")}</select>
      <button class="btn primary" data-act="new">+ Record sale</button>`;

    el.innerHTML = (isAdmin() ? "" : `<div class="alert info">You earn <b>${Number(me.commission_rate)}% commission</b> on every sale an admin approves. Record each sale here with the client details.</div>`) +
      `<div class="kpis">
        ${kpi(f.all ? "Approved sales (all time)" : "Approved sales", money(total(approved, "amount")), `${plural(approved.length, "sale")}`, "green")}
        ${kpi(isAdmin() ? "Commission payable" : "My commission", money(total(approved, "commission_amount")), "", "amber")}
        ${kpi("Awaiting approval", sales.filter((s) => s.status === "pending").length, money(total(sales.filter((s) => s.status === "pending"), "amount")))}
        ${kpi("Remaining payments", money(sales.filter((s) => s.status !== "rejected").reduce((a, s) => a + Math.max(0, owedOf(s)), 0)), `${plural(sales.filter((s) => s.status !== "rejected" && owedOf(s) > 0).length, "sale")} not fully paid`, "amber")}
      </div>` +
      card("Sales", table(`<th>Date</th>${isAdmin() ? "<th>Sold by</th>" : ""}<th>Client &amp; product</th><th class="num">Amount</th><th class="num">Commission</th><th>Status</th><th></th>`,
        rows, otherMonths.length
          ? `No sales in ${monthLabel(period)}. Sales were recorded in:<div class="month-jump">${otherMonths.slice(0, 6).map(([m, n]) => `<button class="btn sm" data-act="month" data-id="${m}">${monthLabel(m + "-01")} (${n})</button>`).join("")}<button class="btn sm" data-act="allmonths">Show all months</button></div>`
          : f.all ? "No sales recorded yet." : `No sales recorded in ${monthLabel(period)}.`), `<div class="toolbar">${tools}</div>`);

    $$("[data-filter]", el).forEach((s) => (s.onchange = () => { f[s.dataset.filter] = s.dataset.filter === "all" ? !!s.value : s.value; route(); }));
    if (f.all) $("#page-sub").textContent = "All sales, every month";
    bindActions(el, {
      month: (m) => { f.all = false; period = m + "-01"; $("#month").value = m; route(); },
      allmonths: () => { f.all = true; route(); },
      new: () => saleForm(),
      edit: (id) => saleForm(sales.find((s) => s.id === id)),
      money: (id) => clientPayments(sales.find((s) => s.id === id)),
      approve: async (id) => { await q(sb.from("sales").update({ status: "approved" }).eq("id", id)); toast("Sale approved"); reload(); },
      reject: (id) => openForm({
        title: "Reject sale", submit: "Reject",
        fields: [{ name: "review_note", label: "Reason (visible to staff member)", type: "textarea", full: true, required: true }],
        onSubmit: async (d) => { await q(sb.from("sales").update({ status: "rejected", review_note: d.review_note }).eq("id", id)); toast("Sale rejected"); reload(); },
      }),
      del: async (id) => { if (confirm("Delete this sale?")) { await q(sb.from("sales").delete().eq("id", id)); toast("Deleted"); route(); } },
    });
  };

  const PAY_METHODS = { bank: "Bank transfer", cash: "Cash", cheque: "Cheque", card: "Card", other: "Other" };
  const owedOf = (s) => Number(s.balance ?? (Number(s.amount) - Number(s.amount_received || 0)));
  const owedLine = (s, recs) => {
    if (s.status === "rejected") return "";
    const n = recs?.length || 0, last = n ? recs[recs.length - 1].received_on : null;
    const paid = Number(s.amount_received || 0);
    if (owedOf(s) <= 0) return `<div class="cell-sub txt-green">Paid in full${n > 1 ? ` · ${n} payments` : ""}</div>`;
    return `<div class="cell-sub">${paid ? `Paid ${money(paid)}${n ? ` · ${plural(n, "payment")}, last ${fmtDate(last)}` : ""}` : "Nothing paid yet"}</div><div class="cell-sub txt-amber"><b>Remaining ${money(owedOf(s))}</b></div>`;
  };
  const daysAgo = (d) => { const n = Math.floor((Date.now() - new Date(d + "T00:00")) / 864e5); return n <= 0 ? "today" : n === 1 ? "yesterday" : `${n} days ago`; };

  // Payments a client made towards one sale (admins record them)
  async function clientPayments(s, done = reload) {
    const recs = await q(sb.from("sale_receipts").select("*").eq("sale_id", s.id).order("received_on"));
    const got = recs.reduce((a, r) => a + Number(r.amount), 0);
    const bal = Math.round((Number(s.amount) - got) * 100) / 100;
    const hist = recs.length
      ? `<b>Payments so far</b><table class="mini-table"><tbody>${recs.map((r) => `<tr><td>${fmtDate(r.received_on)}</td><td>${esc(PAY_METHODS[r.method] || "")}${r.note ? ` · ${esc(r.note)}` : ""}</td><td class="num">${money(r.amount)}</td><td><button type="button" class="icon-btn" data-rm="${r.id}" title="Remove this payment">✕</button></td></tr>`).join("")}</tbody></table>`
      : "No payments yet.";
    openForm({
      title: `Payments · ${s.client_name}`, submit: bal > 0 ? "Add payment" : "Close",
      fields: [
        { type: "note", html: `${esc(s.product)} · sold ${fmtDate(s.sale_date)}<br>Total <b>${money(s.amount)}</b> · received <b>${money(got)}</b> · ${bal > 0 ? `<b class="txt-amber">${money(bal)} remaining</b>` : `<b class="txt-green">paid in full ✅</b>`}` },
        { type: "note", html: hist },
        ...(bal > 0 ? [
          { name: "amount", label: `Amount paid now (LKR) · up to ${Number(bal).toLocaleString("en-LK")}`, type: "number", value: "", min: 0.01, max: bal, step: "0.01", required: true },
          { name: "received_on", label: "Date paid", type: "date", value: todayISO(), required: true },
          { name: "method", label: "Paid by", type: "select", value: "bank", options: Object.entries(PAY_METHODS) },
          { name: "note", label: "Note (e.g. cheque no. or reference)" },
          { type: "note", html: "The seller and the other admins are told." },
        ] : []),
      ],
      onSubmit: async (d) => {
        if (bal <= 0) return;
        await q(sb.from("sale_receipts").insert({ ...d, sale_id: s.id }));
        toast(d.amount >= bal ? `${s.client_name} has now paid in full ✅` : `Payment added · ${money(bal - d.amount)} remaining`);
        done();
      },
    });
    $("#modal-body").onclick = async (e) => {
      const b = e.target.closest("[data-rm]"); if (!b) return;
      if (!confirm("Remove this payment? Use this only if it was recorded by mistake. The other admins will be told.")) return;
      await q(sb.from("sale_receipts").delete().eq("id", b.dataset.rm));
      toast("Payment removed"); modal.close(); done();
    };
  }

  // ---------- Remaining payments (admin) ----------
  VIEWS.owed = async (el) => {
    const [all, recent] = await Promise.all([
      q(sb.from("sales").select("*").neq("status", "rejected").gt("balance", 0).order("sale_date")),
      q(sb.from("sale_receipts").select("*").order("received_on", { ascending: false }).order("created_at", { ascending: false }).limit(10)),
    ]);
    const owed = all.filter((s) => s.status !== "rejected" && owedOf(s) > 0).sort((a, b) => a.sale_date.localeCompare(b.sale_date));
    const total = owed.reduce((a, s) => a + owedOf(s), 0);
    const clients = new Set(owed.map((s) => s.client_name.trim().toLowerCase())).size;
    const ids = [...new Set(recent.map((r) => r.sale_id))];
    const recSales = ids.length ? Object.fromEntries((await q(sb.from("sales").select("id, client_name, product").in("id", ids))).map((x) => [x.id, x])) : {};

    const rows = owed.map((s) => `<tr>
      <td><b>${esc(s.client_name)}</b><div class="cell-sub">${esc(s.product)}${s.client_contact ? ` · ${esc(s.client_contact)}` : ""}</div></td>
      <td>${person(people[s.staff_id])}</td>
      <td class="nowrap">${fmtDate(s.sale_date)}<div class="cell-sub">${daysAgo(s.sale_date)}${s.status === "pending" ? " · not approved yet" : ""}</div></td>
      <td class="num">${money(s.amount)}<div class="cell-sub">received ${money(s.amount_received || 0)}</div></td>
      <td class="num"><b class="txt-amber">${money(owedOf(s))}</b></td>
      <td class="actions"><button class="btn sm success" data-act="money" data-id="${s.id}">Add payment</button></td>
    </tr>`);
    const recRows = recent.map((r) => `<tr>
      <td class="nowrap">${fmtDate(r.received_on)}</td>
      <td><b>${esc(recSales[r.sale_id]?.client_name || "—")}</b><div class="cell-sub">${esc(recSales[r.sale_id]?.product || "")}</div></td>
      <td>${esc(PAY_METHODS[r.method] || "—")}${r.note ? `<div class="cell-sub">${esc(r.note)}</div>` : ""}</td>
      <td class="num txt-green"><b>${money(r.amount)}</b></td>
    </tr>`);
    el.innerHTML = `<div class="kpis">
        ${kpi("Remaining payments", money(total), `${plural(owed.length, "sale")}`, "amber")}
        ${kpi("Clients still paying", clients, owed.length ? `oldest sale ${fmtDate(owed[0].sale_date)}` : "everyone has paid")}
        ${kpi("Received (last 10)", money(recent.reduce((a, r) => a + Number(r.amount), 0)), `${plural(recent.length, "payment")}`, "green")}
      </div>` +
      card("Sales with a remaining payment", table(`<th>Client &amp; product</th><th>Sold by</th><th>Sale date</th><th class="num">Total</th><th class="num">Remaining</th><th></th>`,
        rows, "No remaining payments. Every sale is paid in full. 🎉"), `<a class="btn sm" href="#/sales">All sales</a>`) +
      card("Latest payments received", table(`<th>Date</th><th>Client</th><th>How</th><th class="num">Amount</th>`, recRows, "No payments recorded yet.")) +
      `<p class="muted">Clients can pay step by step. Each time a client pays, click <b>Add payment</b> and enter the date and amount. The remaining payment goes down automatically. The person who made the sale and the other admins are told. Commission and partner shares are worked out on the full sale amount.</p>`;
    bindActions(el, { money: (id) => clientPayments(owed.find((s) => s.id === id), route) });
  };

  function saleForm(s = {}) {
    const isNew = !s.id;
    const fields = [];
    if (isAdmin()) fields.push({ name: "staff_id", label: "Sold by", type: "select", value: s.staff_id, options: staffOptions(), required: true, full: true });
    fields.push(
      { name: "client_name", label: "Client name", value: s.client_name, required: true },
      { name: "client_contact", label: "Client phone / email", value: s.client_contact },
      { name: "product", label: "Product / system sold", value: s.product, required: true, full: true },
      { name: "sale_date", label: "Sale date", type: "date", value: s.sale_date || todayISO(), required: true },
      { name: "amount", label: `Sale amount (${CFG.currency || "LKR"})`, type: "number", value: s.amount, min: 0.01, step: "0.01", required: true },
      { name: "notes", label: "Notes", type: "textarea", value: s.notes, full: true },
    );
    if (isAdmin() && isNew) fields.push(
      { name: "received_now", label: "Amount received now (optional)", type: "number", min: 0, step: "0.01", placeholder: "e.g. 200000" },
      { name: "received_method", label: "Paid by", type: "select", value: "bank", options: Object.entries(PAY_METHODS) },
    );
    if (isAdmin() && !isNew) fields.push(
      { name: "status", label: "Status", type: "select", value: s.status, options: Object.entries(SALE_STATUS).map(([v, [l]]) => [v, l]) },
      { name: "review_note", label: "Review note", value: s.review_note },
    );
    fields.push({ type: "note", id: "commission-preview", html: "" });

    openForm({
      title: isNew ? "Record a sale" : "Edit sale",
      submit: isNew ? (isAdmin() ? "Record sale" : "Submit for approval") : "Save",
      fields,
      onInput: (form) => {
        const amt = Number(form.elements.amount.value || 0);
        const who = isAdmin() ? people[form.elements.staff_id.value] : me;
        const rate = !isNew && s.staff_id === who?.id ? Number(s.commission_rate) : Number(who?.commission_rate ?? 0);
        if (who?.role === "admin") { $("#commission-preview").innerHTML = "Sold by a partner, so there's <b>no sales commission</b>. The company keeps its full share."; return; }
        $("#commission-preview").innerHTML = who
          ? `Commission at <b>${rate}%</b>: <b>${money((amt * rate) / 100)}</b>${isAdmin() ? "" : ". It is paid once an admin approves the sale."}`
          : "Select who made the sale to see the commission.";
      },
      onSubmit: async (d) => {
        if (!isAdmin()) d.staff_id = me.id;
        if (isNew) {
          if (isAdmin()) d.status = "approved"; // sales recorded by an admin are approved straight away
          const { received_now, received_method } = d; delete d.received_now; delete d.received_method;
          if (received_now > d.amount) { toast("The amount received can't be more than the sale amount", true); throw new Error("received > amount"); }
          const sale = await q(sb.from("sales").insert(d).select().single());
          if (received_now > 0) await q(sb.from("sale_receipts").insert({ sale_id: sale.id, amount: received_now, method: received_method, received_on: d.sale_date }));
        } else await q(sb.from("sales").update(d).eq("id", s.id));
        const saleMonth = monthStart(d.sale_date || s.sale_date);
        const moved = !VIEWS.sales.f?.all && saleMonth !== period;
        if (moved) { period = saleMonth; $("#month").value = saleMonth.slice(0, 7); }
        toast((isNew ? (isAdmin() ? "Sale recorded" : "Sale submitted for approval") : "Sale updated") + (moved ? ` · showing ${monthLabel(saleMonth)}` : "")); reload();
      },
      danger: isNew || !isAdmin() ? null : { label: "Delete sale", confirm: Number(s.amount_received) > 0 ? `Delete this sale?\n\nThe client has already paid ${money(s.amount_received)} for it. That payment history will be deleted too.` : "Delete this sale?", onClick: async () => { await q(sb.from("sales").delete().eq("id", s.id)); toast("Deleted"); reload(); } },
    });
  }

  // ---------- Profit split (partners 20% each, company 40%, commission from company part) ----------
  const partners = () => Object.values(people).filter((p) => p.role === "admin" && p.status === "active" && Number(p.share_percent) > 0)
    .sort((a, b) => (a.full_name || "").localeCompare(b.full_name || ""));
  async function splitCard(withEdit) {
    const x = (await q(sb.rpc("company_split", { p_period: period })))[0] || { sales_total: 0, sales_count: 0, company_gross: 0, commissions: 0, company_keeps: 0 };
    const total = Number(x.sales_total);
    const companyPct = 100 - partners().reduce((a, p) => a + Number(p.share_percent), 0);
    const row = (label, pct, amount, cls = "") => `<tr class="${cls}"><td>${label}${pct ? `<span class="pct-m">${pct}</span>` : ""}</td><td class="num pct">${pct}</td><td class="num">${money(amount)}</td></tr>`;
    const body = `<div class="table-wrap"><table class="split"><thead><tr><th>Who</th><th class="num pct">Share</th><th class="num">Amount</th></tr></thead><tbody>
      ${row(`<b>Total approved sales</b> <span class="muted">(${plural(x.sales_count, "sale")})</span>`, "100%", total, "split-total")}
      ${partners().map((p) => row(`<b>${esc(p.full_name || p.email)}</b> <span class="muted">partner</span>`, Number(p.share_percent) + "%", (total * p.share_percent) / 100)).join("")}
      ${row("<b>EPOCH company</b>", companyPct + "%", x.company_gross, "split-company")}
      ${row(`<span class="indent">− Sales assistant commissions</span>`, "", -x.commissions, "split-sub")}
      ${row(`<span class="indent"><b>Company keeps</b></span>`, total ? Math.round((x.company_keeps / total) * 1000) / 10 + "%" : "", x.company_keeps, "split-keeps")}
    </tbody></table></div>`;
    return card(`Profit split · ${monthLabel(period)}`, body, withEdit ? `<button class="btn sm" data-act="shares">Change shares</button>` : "");
  }

  // ---------- Payroll (admin) ----------
  VIEWS.payroll = async (el) => {
    const [from, to] = range();
    const [pays, pending] = await Promise.all([
      q(sb.from("payments").select("*").eq("period", period)),
      q(sb.from("sales").select("id").eq("status", "pending").gte("sale_date", from).lt("sale_date", to)),
    ]);
    pays.sort((a, b) => a.pay_type.localeCompare(b.pay_type) * -1 || (people[a.staff_id]?.full_name || "").localeCompare(people[b.staff_id]?.full_name || ""));
    const split = await splitCard(true);
    const tot = (k) => pays.reduce((a, p) => a + Number(p[k]), 0);
    const paid = pays.filter((p) => p.status === "paid");

    const rows = pays.map((p) => `<tr>
      <td>${person(people[p.staff_id], people[p.staff_id]?.bank_account ? `${people[p.staff_id].bank_name || ""} ${people[p.staff_id].bank_account}` : "No bank details")}</td>
      <td class="num">${money(earned(p))}<div class="cell-sub">${isSet(p) ? `<span class="txt-amber">Set by admin</span>${p.pay_type !== "other" || calculated(p) ? ` · calculated ${money(calculated(p))}` : ""}` : payBasis(p)}</div></td>
      <td class="num">${Number(p.bonus) ? `<div class="txt-green">+${money(p.bonus)}</div>` : ""}${Number(p.deductions) ? `<div class="txt-red">−${money(p.deductions)}</div>` : ""}${!Number(p.bonus) && !Number(p.deductions) ? "—" : ""}</td>
      <td class="num"><b>${money(p.net_amount)}</b></td>
      <td>${statusPill(PAY_STATUS, p.status)}${p.status === "paid" ? `<div class="muted" style="font-size:12px">${fmtDate(p.paid_on)}${p.reference ? " · " + esc(p.reference) : ""}</div>` : ""}</td>
      <td class="actions">${p.status === "pending" ? `<button class="btn sm success" data-act="pay" data-id="${p.id}">Mark paid</button>` : ""}<button class="btn sm" data-act="edit" data-id="${p.id}">Edit</button><button class="btn sm" data-act="slip" data-id="${p.id}">Payslip</button></td>
    </tr>`);
    const foot = pays.length ? `<tfoot><tr><td>Total</td><td class="num">${money(pays.reduce((a, p) => a + earned(p), 0))}</td><td class="num">${tot("bonus") ? `<div class="txt-green">+${money(tot("bonus"))}</div>` : ""}${tot("deductions") ? `<div class="txt-red">−${money(tot("deductions"))}</div>` : ""}${!tot("bonus") && !tot("deductions") ? "—" : ""}</td><td class="num">${money(tot("net_amount"))}</td><td colspan="2"></td></tr></tfoot>` : "";

    el.innerHTML =
      (pending.length ? `<div class="alert"><b>${pending.length}</b> sale${pending.length > 1 ? "s" : ""} for this month ${pending.length > 1 ? "are" : "is"} still pending. Approve ${pending.length > 1 ? "them" : "it"} before calculating payroll so the commission is included.<span class="spacer"></span><a class="btn sm" href="#/sales">Review sales</a></div>` : "") +
      `<div class="kpis">
        ${kpi("Total to pay out", money(tot("net_amount")), `${pays.length} people`)}
        ${kpi("Paid", money(paid.reduce((a, p) => a + Number(p.net_amount), 0)), `${plural(paid.length, "payment")}`, "green")}
        ${kpi("Still to pay", money(pays.filter((p) => p.status === "pending").reduce((a, p) => a + Number(p.net_amount), 0)), `${plural(pays.length - paid.length, "payment")}`, "amber")}
      </div>` + split +
      card(`Payroll · ${monthLabel(period)}`, table(
        `<th>Name</th><th class="num">Share / commission</th><th class="num">Bonus / deductions</th><th class="num">Net pay</th><th>Status</th><th></th>`,
        rows, "No payroll yet for this month. Click “Calculate payroll” to build it from approved sales.", foot),
        `<div class="toolbar">${pays.length ? `<button class="btn" data-act="csv">Export CSV</button>` : ""}<button class="btn" data-act="add">+ Add payment</button><button class="btn primary" data-act="calc">${pays.length ? "Recalculate payroll" : "Calculate payroll"}</button></div>`) +
      `<p class="muted">Payroll is calculated from <b>approved</b> sales in the month. Each partner gets their share of <b>all</b> approved sales. Each sales assistant gets their commission on their <b>own</b> sales, paid out of the company's part. Recalculating updates unpaid rows only. Rows marked <b>Paid</b> are locked, and so are their sales: to fix one, open <b>Edit → Mark as unpaid</b>. Every payroll change is shown to the other admins, and staff are told when they're paid.<br>To pay a different amount, open <b>Edit</b> and type it in <b>Pay amount</b>. To pay someone who isn't on the list (for example a salary), use <b>+ Add payment</b>. To change or remove a partner's share, use <b>Change shares</b>.</p>`;

    bindActions(el, {
      calc: async (_, btn) => {
        btn.disabled = true;
        try { const n = await q(sb.rpc("generate_payroll", { p_period: period })); toast(`Payroll calculated for ${n} staff member${n === 1 ? "" : "s"}`); route(); }
        finally { btn.disabled = false; }
      },
      pay: (id) => markPaid(pays.find((p) => p.id === id)),
      add: () => addPayment(pays),
      shares: () => editShares(pays),
      edit: (id) => editPayment(pays.find((p) => p.id === id)),
      slip: (id) => printPayslip(pays.find((p) => p.id === id)),
      csv: () => downloadCSV(`EPOCH-payroll-${period.slice(0, 7)}.csv`, [
        ["Name", "Email", "Type", "Bank", "Account number", "Sales", "Sales value (LKR)", "Commission (LKR)", "Share %", "Share (LKR)", "Amount set by admin (LKR)", "Bonus (LKR)", "Deductions (LKR)", "Net pay (LKR)", "Status", "Paid on", "Reference"],
        ...pays.map((p) => { const w = people[p.staff_id] || {}; return [w.full_name, w.email, { share: "Partner share", commission: "Commission", other: "Added by admin" }[p.pay_type], w.bank_name, w.bank_account, p.sales_count, p.sales_total, p.commission_total, p.share_percent, p.share_amount, p.amount_override ?? "", p.bonus, p.deductions, p.net_amount, p.status, p.paid_on, p.reference]; }),
      ]),
    });
  };

  const calculated = (p) => Number(p.commission_total) + Number(p.share_amount || 0);
  const isSet = (p) => p.amount_override !== null && p.amount_override !== undefined;
  const earned = (p) => isSet(p) ? Number(p.amount_override) : calculated(p);
  const payBasis = (p) => p.pay_type === "other" && !calculated(p) ? "Added by an admin"
    : `${p.pay_type === "share" ? `Partner ${Number(p.share_percent)}% of` : "Commission on"} ${money(p.sales_total)} · ${plural(p.sales_count, "sale")}`;

  function markPaid(p) {
    const who = people[p.staff_id];
    openForm({
      title: `Mark paid: ${who?.full_name || ""}`, submit: "Confirm payment",
      fields: [
        { type: "note", html: `Net pay <b>${money(p.net_amount)}</b> for ${monthLabel(p.period)}${who?.bank_account ? `<br>Bank: ${esc(who.bank_name || "")} ${esc(who.bank_account)}` : ""}<br>Make the bank transfer first, then record it here.` },
        { name: "paid_on", label: "Paid on", type: "date", value: todayISO(), required: true },
        { name: "reference", label: "Bank / transfer reference", value: p.reference, required: true },
        { name: "notes", label: "Notes", type: "textarea", value: p.notes, full: true },
      ],
      onSubmit: async (d) => { await q(sb.from("payments").update({ ...d, status: "paid" }).eq("id", p.id)); toast(`Payment recorded. ${who?.full_name || "They"} and the other admins have been told.`); route(); },
    });
  }

  // Add a payment by hand (e.g. a salary, or someone with no sales)
  function addPayment(pays) {
    const has = new Set(pays.map((p) => p.staff_id));
    const opts = Object.values(people).filter((p) => p.status === "active" && !has.has(p.id))
      .sort((a, b) => (a.full_name || "").localeCompare(b.full_name || ""))
      .map((p) => [p.id, `${p.full_name || p.email} · ${p.role === "admin" ? "Partner" : p.position || "Staff"}`]);
    if (!opts.length) return toast(`Everyone already has a payroll row for ${monthLabel(period)}. Use Edit on their row to change the amount.`);
    openForm({
      title: `Add payment · ${monthLabel(period)}`, submit: "Add payment",
      fields: [
        { name: "staff_id", label: "Who", type: "select", blank: "— Choose —", options: opts, required: true, full: true },
        { name: "amount_override", label: "Pay amount (LKR)", type: "number", min: 0, step: "0.01", required: true, placeholder: "e.g. 40000" },
        { name: "bonus", label: "Bonus (optional)", type: "number", min: 0, step: "0.01" },
        { name: "notes", label: "What it's for (shown on payslip)", type: "textarea", full: true, placeholder: "e.g. Monthly salary" },
        { type: "note", html: "People who already have a row this month aren't listed: use <b>Edit</b> on their row to change their pay. The other admins are told." },
      ],
      onSubmit: async (d) => {
        await q(sb.from("payments").insert({ ...d, bonus: d.bonus ?? 0, period, pay_type: "other" }));
        toast("Payment added. The other admins have been told."); route();
      },
    });
  }

  // Change or remove partner shares (0% = no share)
  function editShares(pays) {
    const admins = Object.values(people).filter((p) => p.role === "admin" && p.status === "active")
      .sort((a, b) => (a.full_name || "").localeCompare(b.full_name || ""));
    const company = (form) => 100 - admins.reduce((a, p) => a + (Number(form.elements["s_" + p.id].value) || 0), 0);
    openForm({
      title: "Partner shares", submit: "Save shares",
      fields: [
        ...admins.map((p) => ({ name: "s_" + p.id, label: `${p.full_name || p.email} (%)`, type: "number", value: Number(p.share_percent), min: 0, max: 100, step: "0.01", required: true })),
        { type: "note", id: "share-note", html: `Company gets <b>${100 - admins.reduce((a, p) => a + Number(p.share_percent), 0)}%</b> of approved sales. Set a partner to <b>0</b> to remove their share. Months already paid don't change.` },
      ],
      onInput: (form) => { const c = company(form); $("#share-note").innerHTML = c < 0 ? `<b class="txt-red">Shares add up to more than 100%.</b>` : `Company gets <b>${Math.round(c * 100) / 100}%</b> of approved sales. Set a partner to <b>0</b> to remove their share. Months already paid don't change.`; },
      onSubmit: async (d) => {
        const changes = admins.map((p) => ({ p, v: Number(d["s_" + p.id]) || 0 })).filter((c) => c.v !== Number(c.p.share_percent))
          .sort((a, b) => (a.v - Number(a.p.share_percent)) - (b.v - Number(b.p.share_percent)));   // lower ones first, so the total never goes over 100%
        if (admins.reduce((a, p) => a + (Number(d["s_" + p.id]) || 0), 0) > 100) { toast("Shares add up to more than 100%", true); throw new Error("shares over 100%"); }
        for (const c of changes) { await q(sb.from("profiles").update({ share_percent: c.v }).eq("id", c.p.id)); c.p.share_percent = c.v; }
        if (pays.some((p) => p.status === "pending")) await q(sb.rpc("generate_payroll", { p_period: period }));
        toast(changes.length ? `Shares saved${pays.length ? " and this month's unpaid payroll updated" : ""}` : "No changes"); route();
      },
    });
  }

  function editPayment(p) {
    const who = people[p.staff_id]?.full_name || "this person";
    const earnedNote = (p.pay_type === "other" && !calculated(p) ? "Payment added by an admin."
      : p.pay_type === "share"
      ? `Partner share: ${Number(p.share_percent)}% of ${money(p.sales_total)} company sales = <b>${money(p.share_amount)}</b>`
      : `Commission from ${plural(p.sales_count, "approved sale")}: <b>${money(p.commission_total)}</b>`)
      + (isSet(p) ? `<br>Pay amount set by an admin: <b>${money(p.amount_override)}</b>` : "");

    if (p.status === "paid") {
      // Paid: amounts are locked. Only the payment details can change; to fix an amount, mark it unpaid first.
      return openForm({
        title: `Paid payment: ${who}`,
        fields: [
          { type: "note", html: `${earnedNote}<br>Net paid <b>${money(p.net_amount)}</b> for ${monthLabel(p.period)}.<br>The amount is locked because it's paid. To change it, use <b>Mark as unpaid</b>, edit it, then mark it paid again. The other admins and ${esc(who)} are told.` },
          { name: "paid_on", label: "Paid on", type: "date", value: p.paid_on, required: true },
          { name: "reference", label: "Bank / transfer reference", value: p.reference, required: true },
          { name: "notes", label: "Notes (shown on payslip)", type: "textarea", value: p.notes, full: true },
        ],
        onSubmit: async (d) => {
          await q(sb.from("payments").update(d).eq("id", p.id));
          toast("Payment details saved. The other admins have been told."); route();
        },
        danger: { label: "Mark as unpaid",
          confirm: `Mark ${who}'s ${monthLabel(p.period)} payment (${money(p.net_amount)}) as unpaid?\n\nUse this only if the payment was recorded by mistake. ${who} and the other admins will be told.`,
          onClick: async () => { await q(sb.from("payments").update({ status: "pending" }).eq("id", p.id)); toast("Marked as unpaid. Everyone involved has been told."); route(); } },
      });
    }

    openForm({
      title: `Edit payment: ${who}`,
      fields: [
        { type: "note", html: earnedNote },
        { name: "amount_override", label: p.pay_type === "other" ? "Pay amount (LKR)" : "Pay amount (LKR) · leave empty to use the calculated amount", type: "number",
          value: p.amount_override ?? "", min: 0, step: "0.01", required: p.pay_type === "other" && !calculated(p),
          placeholder: p.pay_type === "other" && !calculated(p) ? "e.g. 40000" : `Calculated: ${Number(calculated(p)).toLocaleString("en-LK")}` },
        { name: "bonus", label: "Bonus", type: "number", value: p.bonus, min: 0, step: "0.01" },
        { name: "deductions", label: "Deductions / advances", type: "number", value: p.deductions, min: 0, step: "0.01" },
        { name: "notes", label: "Notes (shown on payslip)", type: "textarea", value: p.notes, full: true },
        { type: "note", html: "The other admins are told when the pay amount, bonus or deductions change." },
      ],
      onSubmit: async (d) => {
        d.bonus = d.bonus ?? 0; d.deductions = d.deductions ?? 0;
        await q(sb.from("payments").update(d).eq("id", p.id)); toast("Payment updated"); route();
      },
      danger: { label: "Delete", confirm: `Delete ${who}'s ${monthLabel(p.period)} payroll row?\n\nIt comes back if you recalculate payroll. The other admins will be told.`,
        onClick: async () => { await q(sb.from("payments").delete().eq("id", p.id)); toast("Payroll row deleted. The other admins have been told."); route(); } },
    });
  }

  // ---------- My payments (staff) ----------
  VIEWS.payments = async (el) => {
    const pays = await q(sb.from("payments").select("*").eq("staff_id", me.id).order("period", { ascending: false }));
    const paidTotal = pays.filter((p) => p.status === "paid").reduce((a, p) => a + Number(p.net_amount), 0);
    const rows = pays.map((p) => `<tr>
      <td><b>${monthLabel(p.period)}</b></td>
      <td class="num">${p.sales_count}</td>
      <td class="num">${money(earned(p))}</td>
      <td class="num">${Number(p.bonus) ? money(p.bonus) : "—"}</td>
      <td class="num">${Number(p.deductions) ? "−" + money(p.deductions) : "—"}</td>
      <td class="num"><b>${money(p.net_amount)}</b></td>
      <td>${statusPill(PAY_STATUS, p.status)}${p.status === "paid" ? `<div class="muted" style="font-size:12px">${fmtDate(p.paid_on)}</div>` : ""}</td>
      <td class="actions"><button class="btn sm" data-act="slip" data-id="${p.id}">Payslip</button></td>
    </tr>`);
    el.innerHTML = `<div class="kpis">${kpi("Total received", money(paidTotal), `${plural(pays.filter((p) => p.status === "paid").length, "payment")}`, "green")}${kpi("Commission rate", Number(me.commission_rate) + "%")}</div>` +
      card("Payment history", table(`<th>Month</th><th class="num">Sales</th><th class="num">Earned</th><th class="num">Bonus</th><th class="num">Deductions</th><th class="num">Net pay</th><th>Status</th><th></th>`,
        rows, "No payments yet. Payments appear here after an admin runs payroll for the month."));
    bindActions(el, { slip: (id) => printPayslip(pays.find((p) => p.id === id)) });
  };

  // ---------- Payslip ----------
  async function printPayslip(p) {
    const who = people[p.staff_id] || me;
    let sq = sb.from("sales").select("*").eq("status", "approved").gte("sale_date", p.period).lt("sale_date", nextMonth(p.period)).order("sale_date");
    if (p.pay_type !== "share") sq = sq.eq("staff_id", p.staff_id);
    const sales = await q(sq);
    const isShare = p.pay_type === "share";
    $("#print-area").innerHTML = `<div class="payslip">
      <div class="payslip-head"><div><img class="payslip-logo" src="images/logo-full.jpg" alt="${esc(CFG.companyName || "EPOCH")}" /><div class="muted">${p.pay_type === "share" ? "Partner share statement" : p.pay_type === "other" ? "Payslip" : "Commission payslip"}</div></div><h2>${monthLabel(p.period)}<br>${statusPill(PAY_STATUS, p.status)}</h2></div>
      <div class="info">
        <div><b>Name:</b> ${esc(who.full_name)}</div><div><b>Position:</b> ${esc(who.position)}</div>
        <div><b>Email:</b> ${esc(who.email)}</div><div><b>${p.pay_type === "share" ? "Partner share" : "Commission rate"}:</b> ${Number(p.pay_type === "share" ? p.share_percent : who.commission_rate)}%</div>
        <div><b>Bank:</b> ${esc(who.bank_name || "—")}</div><div><b>Account:</b> ${esc(who.bank_account || "—")}</div>
        ${p.status === "paid" ? `<div><b>Paid on:</b> ${fmtDate(p.paid_on)}</div><div><b>Reference:</b> ${esc(p.reference || "—")}</div>` : ""}
      </div>
      <table><thead><tr><th>Date</th><th>Client</th><th>Product</th><th class="num">Sale amount</th><th class="num">${isShare ? `Your ${Number(p.share_percent)}%` : "Commission"}</th></tr></thead>
      <tbody>${sales.map((s) => `<tr><td>${fmtDate(s.sale_date)}</td><td>${esc(s.client_name)}</td><td>${esc(s.product)}</td><td class="num">${money(s.amount)}</td><td class="num">${money(isShare ? (s.amount * p.share_percent) / 100 : s.commission_amount)}</td></tr>`).join("") || `<tr><td colspan="5" class="muted">No approved sales this month.</td></tr>`}</tbody></table>
      <table style="margin-top:20px"><tbody>
        ${p.pay_type === "other" && !calculated(p) ? "" : `<tr><td>${isShare ? `Partner share: ${Number(p.share_percent)}% of all company sales (${plural(p.sales_count, "sale")}, total ${money(p.sales_total)})` : `Commission (${plural(p.sales_count, "sale")}, total ${money(p.sales_total)})`}${isSet(p) ? " <i>(calculated, replaced below)</i>" : ""}</td><td class="num">${money(calculated(p))}</td></tr>`}
        ${isSet(p) ? `<tr><td><b>Pay for ${monthLabel(p.period)}</b></td><td class="num"><b>${money(p.amount_override)}</b></td></tr>` : ""}
        <tr><td>Bonus</td><td class="num">${money(p.bonus)}</td></tr>
        <tr><td>Deductions / advances</td><td class="num">−${money(p.deductions)}</td></tr>
        <tr class="net"><td><b>Net pay</b></td><td class="num"><b>${money(p.net_amount)}</b></td></tr>
      </tbody></table>
      ${p.notes ? `<p><b>Notes:</b> ${esc(p.notes)}</p>` : ""}
      <div class="foot">Generated ${fmtDateTime(new Date().toISOString())} · ${esc(CFG.companyName || "EPOCH")} Team Management</div>
    </div>`;
    window.print();
  }

  // ---------- Activity log (admin) ----------
  VIEWS.activity = async (el) => {
    const rows = await q(sb.from("activity_log").select("*").order("created_at", { ascending: false }).limit(200));
    const name = (id) => people[id]?.full_name || people[id]?.email || "Unknown";
    const verb = { insert: "created", update: "updated", delete: "deleted" };
    const describe = (r) => {
      const d = r.details || {};
      switch (r.entity) {
        case "sales": return `sale <b>${money(d.amount)}</b> to ${esc(d.client_name)} by ${esc(name(d.staff_id))} ${statusPill(SALE_STATUS, d.status)}`;
        case "payments": return `payment for ${esc(name(d.staff_id))}, ${d.period ? monthLabel(d.period) : ""}: <b>${money(d.net_amount)}</b> ${statusPill(PAY_STATUS, d.status)}`;
        case "profiles": return `profile of ${esc(d.full_name || d.email)} ${statusPill(USER_STATUS, d.status)}`;
        case "tasks": return `task “${esc(d.title)}”${d.assigned_to ? ` for ${esc(name(d.assigned_to))}` : ""}`;
        case "leave_requests": return `leave for ${esc(name(d.staff_id))}, ${fmtDate(d.start_date)} – ${fmtDate(d.end_date)} ${statusPill(LEAVE_STATUS, d.status)}`;
        case "attendance": return `attendance of ${esc(name(d.staff_id))} on ${fmtDate(d.work_date)}`;
        case "announcements": return `announcement “${esc(d.title)}”`;
        case "documents": return `document “${esc(d.title)}” for ${esc(name(d.staff_id))}`;
        default: return r.entity;
      }
    };
    el.innerHTML = card("Recent activity (last 200)", rows.length
      ? `<ul class="feed">${rows.map((r) => `<li>${r.actor ? avatar(people[r.actor]) : `<span class="avatar" style="background:#8a94a8">S</span>`}<div><b>${r.actor ? esc(name(r.actor)) : "System"}</b> ${verb[r.action] || r.action} ${describe(r)}</div><span class="when">${fmtDateTime(r.created_at)}</span></li>`).join("")}</ul>`
      : `<div class="empty">No activity yet.</div>`);
  };

  // ---------- Attendance ----------
  const fmtTime = (d) => d ? new Date(d).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : "—";
  const hoursBetween = (a, b) => (a && b ? (new Date(b) - new Date(a)) / 36e5 : 0);
  const fmtHours = (h) => h ? `${Math.floor(h)}h ${String(Math.round((h % 1) * 60)).padStart(2, "0")}m` : "—";

  async function todayCard() {
    const rec = (await q(sb.from("attendance").select("*").eq("staff_id", me.id).eq("work_date", todayISO()))).at(0);
    let body;
    if (!rec) body = `<div class="clock"><div><div class="muted">You haven't checked in today</div><div class="clock-time" data-clock></div></div><button class="btn primary lg" data-act="checkin">Check in</button></div>`;
    else if (!rec.check_out) body = `<div class="clock"><div><div class="muted">Checked in at <b>${fmtTime(rec.check_in)}</b></div><div class="clock-time" data-clock></div></div><button class="btn danger lg" data-act="checkout" data-id="${rec.id}">Check out</button></div>`;
    else body = `<div class="clock"><div><div class="muted">Today: ${fmtTime(rec.check_in)} – ${fmtTime(rec.check_out)}</div><div class="clock-time">${fmtHours(hoursBetween(rec.check_in, rec.check_out))}</div></div>${pill("Done for today", "green")}</div>`;
    return card(`Today · ${fmtDate(todayISO())}`, `<div class="card-body">${body}</div>`);
  }
  const attendanceActions = {
    checkin: async (_, btn) => { btn.disabled = true; await q(sb.from("attendance").insert({ staff_id: me.id, work_date: todayISO(), check_in: new Date().toISOString() })); toast("Checked in. Have a good day!"); route(); },
    checkout: async (id, btn) => { if (!confirm("Check out for today?")) return; btn.disabled = true; await q(sb.from("attendance").update({ check_out: new Date().toISOString() }).eq("id", id)); toast("Checked out. See you tomorrow!"); route(); },
  };
  function startClock(el) {
    clearInterval(startClock.t);
    const tick = () => $$("[data-clock]", el).forEach((c) => (c.textContent = new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" })));
    tick(); startClock.t = setInterval(tick, 1000);
  }

  VIEWS.attendance = async (el) => {
    const [from, to] = range();
    const f = VIEWS.attendance.f || (VIEWS.attendance.f = { staff: "" });
    let query = sb.from("attendance").select("*").gte("work_date", from).lt("work_date", to).order("work_date", { ascending: false });
    if (!isAdmin()) query = query.eq("staff_id", me.id);
    else if (f.staff) query = query.eq("staff_id", f.staff);
    const [rows, today] = await Promise.all([q(query), todayCard()]);
    const totalH = rows.reduce((a, r) => a + hoursBetween(r.check_in, r.check_out), 0);
    let html = today;

    if (isAdmin()) {
      const [todayRows, leaves, summary] = await Promise.all([
        q(sb.from("attendance").select("*").eq("work_date", todayISO())),
        q(sb.from("leave_requests").select("staff_id").eq("status", "approved").lte("start_date", todayISO()).gte("end_date", todayISO())),
        q(sb.rpc("monthly_summary", { p_period: period })),
      ]);
      const onLeave = new Set(leaves.map((l) => l.staff_id));
      const staff = activePeople().filter((p) => p.role === "staff");
      const byId = Object.fromEntries(todayRows.map((r) => [r.staff_id, r]));
      const state = (p) => byId[p.id] ? (byId[p.id].check_out ? pill(`Out ${fmtTime(byId[p.id].check_out)}`, "gray") : pill(`In since ${fmtTime(byId[p.id].check_in)}`, "green")) : onLeave.has(p.id) ? pill("On leave", "blue") : pill("Not checked in", "amber");
      html += `<div class="kpis">${kpi("Present today", `${staff.filter((p) => byId[p.id]).length} / ${staff.length}`, "", "green")}${kpi("On leave today", staff.filter((p) => onLeave.has(p.id)).length)}${kpi("Hours this month", fmtHours(totalH), f.staff ? esc(people[f.staff]?.full_name) : "All staff")}</div>`;
      html += card("Who's in today", table(`<th>Staff member</th><th>Status</th>`, staff.map((p) => `<tr><td>${person(p, p.position)}</td><td>${state(p)}</td></tr>`), "No active staff."));
      html += card(`Monthly attendance · ${monthLabel(period)}`, table(`<th>Staff member</th><th class="num">Days present</th><th class="num">Leave days</th>`,
        summary.map((r) => `<tr><td>${person(people[r.staff_id] || { id: r.staff_id, full_name: r.full_name })}</td><td class="num">${r.days_present}</td><td class="num">${r.leave_days}</td></tr>`), "No staff."));
    } else {
      html += `<div class="kpis">${kpi("Days present", rows.filter((r) => r.check_in).length)}${kpi("Hours this month", fmtHours(totalH))}</div>`;
    }
    const recRows = rows.map((r) => `<tr>
      <td style="white-space:nowrap">${fmtDate(r.work_date)}</td>
      ${isAdmin() ? `<td>${person(people[r.staff_id])}</td>` : ""}
      <td>${fmtTime(r.check_in)}</td><td>${r.check_out ? fmtTime(r.check_out) : r.work_date === todayISO() ? pill("Working", "green") : pill("No check-out", "amber")}</td>
      <td class="num">${fmtHours(hoursBetween(r.check_in, r.check_out))}</td>
      <td class="text">${esc(r.note || "")}</td>
      <td class="actions">${isAdmin() ? `<button class="btn sm" data-act="edit" data-id="${r.id}">Edit</button>` : ""}</td>
    </tr>`);
    const tools = isAdmin() ? `<div class="toolbar"><select data-filter="staff"><option value="">All staff</option>${staffOptions().map(([v, l]) => `<option value="${v}" ${v === f.staff ? "selected" : ""}>${esc(l)}</option>`).join("")}</select><button class="btn" data-act="add">+ Add record</button></div>` : "";
    html += card("Attendance records", table(`<th>Date</th>${isAdmin() ? "<th>Staff</th>" : ""}<th>Check in</th><th>Check out</th><th class="num">Hours</th><th>Note</th><th></th>`, recRows, "No attendance records this month."), tools);
    el.innerHTML = html;
    startClock(el);
    $$("[data-filter]", el).forEach((s) => (s.onchange = () => { f[s.dataset.filter] = s.value; route(); }));
    bindActions(el, { ...attendanceActions, edit: (id) => attendanceForm(rows.find((r) => r.id === id)), add: () => attendanceForm() });
  };

  function attendanceForm(r = {}) {
    const isNew = !r.id;
    const local = (ts) => ts ? new Date(new Date(ts).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : "";
    openForm({
      title: isNew ? "Add attendance record" : `Edit attendance: ${people[r.staff_id]?.full_name || ""}`,
      fields: [
        ...(isNew ? [{ name: "staff_id", label: "Staff member", type: "select", options: staffOptions(), required: true, full: true }] : []),
        { name: "work_date", label: "Date", type: "date", value: r.work_date || todayISO(), required: true, full: true },
        { name: "check_in", label: "Check in", type: "datetime-local", value: local(r.check_in), required: true },
        { name: "check_out", label: "Check out", type: "datetime-local", value: local(r.check_out) },
        { name: "note", label: "Note", value: r.note, full: true, placeholder: "e.g. Forgot to check out" },
      ],
      onSubmit: async (d) => {
        d.check_in = d.check_in ? new Date(d.check_in).toISOString() : null;
        d.check_out = d.check_out ? new Date(d.check_out).toISOString() : null;
        if (isNew) await q(sb.from("attendance").insert(d)); else await q(sb.from("attendance").update(d).eq("id", r.id));
        toast("Saved"); route();
      },
      danger: isNew ? null : { label: "Delete", confirm: "Delete this attendance record?", onClick: async () => { await q(sb.from("attendance").delete().eq("id", r.id)); toast("Deleted"); route(); } },
    });
  }

  // ---------- Leave ----------
  const LEAVE_STATUS = { pending: ["Pending", "amber"], approved: ["Approved", "green"], rejected: ["Rejected", "red"], cancelled: ["Cancelled", "gray"] };
  const LEAVE_TYPE = { annual: "Annual", sick: "Sick", casual: "Casual", unpaid: "Unpaid", other: "Other" };

  VIEWS.leave = async (el) => {
    const f = VIEWS.leave.f || (VIEWS.leave.f = { status: isAdmin() ? "pending" : "" });
    let query = sb.from("leave_requests").select("*").order("start_date", { ascending: false }).limit(200);
    if (!isAdmin()) query = query.eq("staff_id", me.id);
    if (f.status) query = query.eq("status", f.status);
    const rows = await q(query);
    const year = todayISO().slice(0, 4);
    const myYear = !isAdmin() ? await q(sb.from("leave_requests").select("days, leave_type").eq("staff_id", me.id).eq("status", "approved").gte("start_date", `${year}-01-01`).lte("start_date", `${year}-12-31`)) : [];
    const upcoming = isAdmin() ? await q(sb.from("leave_requests").select("*").eq("status", "approved").gte("end_date", todayISO()).order("start_date").limit(10)) : [];

    const tr = rows.map((l) => `<tr>
      ${isAdmin() ? `<td>${person(people[l.staff_id])}</td>` : ""}
      <td>${LEAVE_TYPE[l.leave_type]}</td>
      <td style="white-space:nowrap">${fmtDate(l.start_date)} – ${fmtDate(l.end_date)}</td>
      <td class="num">${l.days}</td>
      <td class="text" style="max-width:320px">${esc(l.reason || "")}</td>
      <td>${statusPill(LEAVE_STATUS, l.status)}${l.review_note ? `<div class="muted" style="font-size:12px">${esc(l.review_note)}</div>` : ""}</td>
      <td class="actions">${isAdmin()
        ? (l.status === "pending" ? `<button class="btn sm success" data-act="approve" data-id="${l.id}">Approve</button><button class="btn sm danger" data-act="reject" data-id="${l.id}">Reject</button>` : `<button class="btn sm" data-act="reopen" data-id="${l.id}">Reopen</button>`)
        : (l.status === "pending" ? `<button class="btn sm danger" data-act="cancel" data-id="${l.id}">Cancel</button>` : "")}</td>
    </tr>`);
    const tools = `<div class="toolbar"><select data-filter="status"><option value="">All requests</option>${Object.entries(LEAVE_STATUS).map(([v, [l]]) => `<option value="${v}" ${v === f.status ? "selected" : ""}>${l}</option>`).join("")}</select>${isAdmin() ? "" : `<button class="btn primary" data-act="new">+ Request leave</button>`}</div>`;
    let html = "";
    if (!isAdmin()) html += `<div class="kpis">${kpi(`Leave taken in ${year}`, myYear.reduce((a, l) => a + l.days, 0) + " days")}${kpi("Sick leave", myYear.filter((l) => l.leave_type === "sick").reduce((a, l) => a + l.days, 0) + " days")}${kpi("Pending requests", rows.filter((l) => l.status === "pending").length, "", "amber")}</div>`;
    else html += card("On leave now & upcoming", table(`<th>Staff member</th><th>Type</th><th>Dates</th><th class="num">Days</th>`,
      upcoming.map((l) => `<tr><td>${person(people[l.staff_id])}</td><td>${LEAVE_TYPE[l.leave_type]}</td><td>${fmtDate(l.start_date)} – ${fmtDate(l.end_date)}</td><td class="num">${l.days}</td></tr>`), "Nobody is on leave."));
    html += card(isAdmin() ? "Leave requests" : "My leave requests", table(`${isAdmin() ? "<th>Staff member</th>" : ""}<th>Type</th><th>Dates</th><th class="num">Days</th><th>Reason</th><th>Status</th><th></th>`, tr, "No leave requests here."), tools);
    el.innerHTML = html;
    $$("[data-filter]", el).forEach((s) => (s.onchange = () => { f[s.dataset.filter] = s.value; route(); }));
    const set = async (id, patch, msg) => { await q(sb.from("leave_requests").update(patch).eq("id", id)); toast(msg); reload(); };
    bindActions(el, {
      new: () => openForm({
        title: "Request leave", submit: "Send request",
        fields: [
          { name: "leave_type", label: "Type", type: "select", options: Object.entries(LEAVE_TYPE), value: "annual", full: true },
          { name: "start_date", label: "From", type: "date", required: true, value: todayISO() },
          { name: "end_date", label: "To", type: "date", required: true, value: todayISO() },
          { name: "reason", label: "Reason", type: "textarea", full: true },
        ],
        onSubmit: async (d) => {
          if (d.end_date < d.start_date) { toast("The end date must be on or after the start date", true); throw new Error("dates"); }
          await q(sb.from("leave_requests").insert({ ...d, staff_id: me.id })); toast("Leave request sent"); route();
        },
      }),
      cancel: (id) => confirm("Cancel this leave request?") && set(id, { status: "cancelled" }, "Request cancelled"),
      approve: (id) => set(id, { status: "approved" }, "Leave approved"),
      reopen: (id) => set(id, { status: "pending", review_note: null }, "Request reopened"),
      reject: (id) => openForm({
        title: "Reject leave request", submit: "Reject",
        fields: [{ name: "review_note", label: "Reason (visible to staff member)", type: "textarea", full: true, required: true }],
        onSubmit: (d) => set(id, { status: "rejected", review_note: d.review_note }, "Leave rejected"),
      }),
    });
  };

  // ---------- Announcements ----------
  VIEWS.announcements = async (el) => {
    const rows = await q(sb.from("announcements").select("*").order("pinned", { ascending: false }).order("created_at", { ascending: false }).limit(100));
    el.innerHTML = (isAdmin() ? `<div class="toolbar" style="margin-bottom:16px"><button class="btn primary" data-act="new">+ New announcement</button></div>` : "") +
      (rows.length ? rows.map((a) => `<div class="card announcement ${a.pinned ? "pinned" : ""}">
        <div class="card-head"><h2>${a.pinned ? "📌 " : ""}${esc(a.title)}</h2><span class="spacer"></span>
          ${isAdmin() ? `<button class="btn sm" data-act="edit" data-id="${a.id}">Edit</button>` : ""}</div>
        <div class="card-body"><div class="ann-body">${esc(a.body)}</div>
        <div class="muted" style="margin-top:12px;font-size:12.5px">${esc(people[a.created_by]?.full_name || "EPOCH admin")} · ${fmtDateTime(a.created_at)}</div></div></div>`).join("")
        : card("Announcements", `<div class="empty">No announcements yet.</div>`));
    bindActions(el, { new: () => announcementForm(), edit: (id) => announcementForm(rows.find((a) => a.id === id)) });
  };

  function announcementForm(a = {}) {
    const isNew = !a.id;
    openForm({
      title: isNew ? "New announcement" : "Edit announcement", submit: isNew ? "Post to team" : "Save",
      fields: [
        { name: "title", label: "Title", value: a.title, required: true, full: true },
        { name: "body", label: "Message", type: "textarea", value: a.body, required: true, full: true },
        { name: "pinned", label: "Pin to top", type: "select", value: String(!!a.pinned), options: [["false", "No"], ["true", "Yes, keep it at the top"]], full: true },
        ...(isNew ? [{ type: "note", html: "Everyone on the team gets a notification." }] : []),
      ],
      onSubmit: async (d) => {
        d.pinned = d.pinned === "true";
        if (isNew) await q(sb.from("announcements").insert(d)); else await q(sb.from("announcements").update(d).eq("id", a.id));
        toast(isNew ? "Announcement posted" : "Saved"); route();
      },
      danger: isNew ? null : { label: "Delete", confirm: "Delete this announcement?", onClick: async () => { await q(sb.from("announcements").delete().eq("id", a.id)); toast("Deleted"); route(); } },
    });
  }

  // ---------- Documents ----------
  const DOC_TYPE = { contract: "Contract", id: "NIC / ID copy", certificate: "Certificate", cv: "CV", bank: "Bank details", other: "Other" };
  const BUCKET = "staff-documents";
  const fmtSize = (b) => !b ? "" : b > 1048576 ? (b / 1048576).toFixed(1) + " MB" : Math.ceil(b / 1024) + " KB";

  VIEWS.documents = async (el) => {
    const f = VIEWS.documents.f || (VIEWS.documents.f = { staff: "" });
    let query = sb.from("documents").select("*").order("created_at", { ascending: false });
    if (!isAdmin()) query = query.eq("staff_id", me.id);
    else if (f.staff) query = query.eq("staff_id", f.staff);
    const docs = await q(query);
    const rows = docs.map((d) => `<tr>
      <td><b>${esc(d.title)}</b><div class="muted" style="font-size:12px">${esc(d.file_path.split("/").pop().replace(/^\d+-/, ""))} ${fmtSize(d.file_size)}</div></td>
      ${isAdmin() ? `<td>${person(people[d.staff_id])}</td>` : ""}
      <td>${pill(DOC_TYPE[d.doc_type] || d.doc_type, "blue")}</td>
      <td>${fmtDate(d.created_at)}</td>
      <td class="actions"><button class="btn sm" data-act="open" data-id="${d.id}">Open</button><button class="btn sm danger" data-act="del" data-id="${d.id}">Delete</button></td>
    </tr>`);
    const tools = `<div class="toolbar">${isAdmin() ? `<select data-filter="staff"><option value="">All staff</option>${staffOptions().map(([v, l]) => `<option value="${v}" ${v === f.staff ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>` : ""}<button class="btn primary" data-act="upload">+ Upload</button></div>`;
    el.innerHTML = `<div class="alert info">Files are private. ${isAdmin() ? "Each staff member sees only their own documents." : "Only you and the EPOCH admins can see your documents."} Maximum file size is 10 MB.</div>` +
      card("Documents", table(`<th>Document</th>${isAdmin() ? "<th>Staff member</th>" : ""}<th>Type</th><th>Uploaded</th><th></th>`, rows, "No documents uploaded yet."), tools);
    $$("[data-filter]", el).forEach((s) => (s.onchange = () => { f[s.dataset.filter] = s.value; route(); }));
    bindActions(el, {
      upload: () => openForm({
        title: "Upload document", submit: "Upload",
        fields: [
          ...(isAdmin() ? [{ name: "staff_id", label: "Staff member", type: "select", options: staffOptions(), value: f.staff, required: true, full: true }] : []),
          { name: "title", label: "Title", required: true, placeholder: "e.g. Employment contract 2026" },
          { name: "doc_type", label: "Type", type: "select", options: Object.entries(DOC_TYPE), value: "other" },
          { name: "file", label: "File (PDF, image, Word, up to 10 MB)", type: "file", required: true, full: true },
        ],
        onSubmit: async (d) => {
          const file = d.file;
          if (file.size > 10 * 1048576) { toast("File is larger than 10 MB", true); throw new Error("size"); }
          const staffId = isAdmin() ? d.staff_id : me.id;
          const path = `${staffId}/${Date.now()}-${file.name.replace(/[^\w.\-]+/g, "_")}`;
          const up = await sb.storage.from(BUCKET).upload(path, file, { contentType: file.type || undefined });
          if (up.error) { toast(up.error.message, true); throw up.error; }
          await q(sb.from("documents").insert({ staff_id: staffId, title: d.title, doc_type: d.doc_type, file_path: path, file_size: file.size }));
          toast("Document uploaded"); route();
        },
      }),
      open: async (id) => {
        const d = docs.find((x) => x.id === id);
        const win = window.open("", "_blank");
        const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(d.file_path, 120);
        if (error) { win?.close(); return toast(error.message, true); }
        if (win) win.location = data.signedUrl; else location.href = data.signedUrl;
      },
      del: async (id) => {
        const d = docs.find((x) => x.id === id);
        if (!confirm(`Delete “${d.title}”?`)) return;
        const rm = await sb.storage.from(BUCKET).remove([d.file_path]);
        if (rm.error) return toast(rm.error.message, true);
        await q(sb.from("documents").delete().eq("id", id)); toast("Deleted"); route();
      },
    });
  };

  // ---------- Monthly staff report (admin, printable) ----------
  async function printStaffReport(id) {
    const p = people[id];
    const [from, to] = range();
    toast("Preparing report…");
    const [summary, tasks, logs, sales, att, leave] = await Promise.all([
      q(sb.rpc("monthly_summary", { p_period: period })),
      q(sb.from("tasks").select("*").eq("assigned_to", id).eq("period", period).order("due_date", { nullsFirst: false })),
      q(sb.from("work_logs").select("*, task:tasks(title)").eq("staff_id", id).gte("log_date", from).lt("log_date", to).order("log_date")),
      q(sb.from("sales").select("*").eq("staff_id", id).gte("sale_date", from).lt("sale_date", to).order("sale_date")),
      q(sb.from("attendance").select("*").eq("staff_id", id).gte("work_date", from).lt("work_date", to).order("work_date")),
      q(sb.from("leave_requests").select("*").eq("staff_id", id).eq("status", "approved").lt("start_date", to).gte("end_date", from)),
    ]);
    const s = summary.find((r) => r.staff_id === id) || {};
    const hours = att.reduce((a, r) => a + hoursBetween(r.check_in, r.check_out), 0);
    const t = (head, rows, empty) => `<table><thead><tr>${head}</tr></thead><tbody>${rows.join("") || `<tr><td colspan="9" class="muted">${empty}</td></tr>`}</tbody></table>`;
    $("#print-area").innerHTML = `<div class="payslip report">
      <div class="payslip-head"><div><img class="payslip-logo" src="images/logo-full.jpg" alt="EPOCH" /><div class="muted">Monthly staff report</div></div><h2>${monthLabel(period)}</h2></div>
      <div class="info"><div><b>Name:</b> ${esc(p.full_name)}</div><div><b>Position:</b> ${esc(p.position)}</div><div><b>Email:</b> ${esc(p.email)}</div><div><b>Phone:</b> ${esc(p.phone || "—")}</div></div>
      <div class="report-kpis">
        <div><b>${s.tasks_done || 0}/${s.tasks_total || 0}</b>tasks done</div><div><b>${Math.round(s.avg_progress || 0)}%</b>avg. progress</div>
        <div><b>${s.days_present || 0}</b>days present</div><div><b>${fmtHours(hours)}</b>at work</div><div><b>${s.leave_days || 0}</b>leave days</div>
        <div><b>${s.sales_count || 0}</b>approved sales</div><div><b>${money(s.sales_total)}</b>sales value</div><div><b>${money(s.commission)}</b>commission</div>
      </div>
      <h3>Tasks</h3>${t("<th>Task</th><th>Due</th><th>Status</th><th class='num'>Progress</th>", tasks.map((x) => `<tr><td>${esc(x.title)}</td><td>${fmtDate(x.due_date)}</td><td>${TASK_STATUS[x.status][0]}</td><td class="num">${x.progress}%</td></tr>`), "No tasks.")}
      <h3>Sales</h3>${t("<th>Date</th><th>Client</th><th>Product</th><th>Status</th><th class='num'>Amount</th><th class='num'>Commission</th>", sales.map((x) => `<tr><td>${fmtDate(x.sale_date)}</td><td>${esc(x.client_name)}</td><td>${esc(x.product)}</td><td>${SALE_STATUS[x.status][0]}</td><td class="num">${money(x.amount)}</td><td class="num">${money(x.commission_amount)}</td></tr>`), "No sales.")}
      <h3>Attendance</h3>${t("<th>Date</th><th>In</th><th>Out</th><th class='num'>Hours</th>", att.map((x) => `<tr><td>${fmtDate(x.work_date)}</td><td>${fmtTime(x.check_in)}</td><td>${fmtTime(x.check_out)}</td><td class="num">${fmtHours(hoursBetween(x.check_in, x.check_out))}</td></tr>`), "No attendance records.")}
      ${leave.length ? `<h3>Leave</h3>${t("<th>Type</th><th>From</th><th>To</th><th class='num'>Days</th>", leave.map((x) => `<tr><td>${LEAVE_TYPE[x.leave_type]}</td><td>${fmtDate(x.start_date)}</td><td>${fmtDate(x.end_date)}</td><td class="num">${x.days}</td></tr>`), "")}` : ""}
      <h3>Work log</h3>${t("<th>Date</th><th>Task</th><th>What was done</th><th class='num'>Hours</th>", logs.map((x) => `<tr><td>${fmtDate(x.log_date)}</td><td>${esc(x.task?.title || "General")}</td><td>${esc(x.summary)}</td><td class="num">${x.hours ?? ""}</td></tr>`), "No work log entries.")}
      <div class="foot">Generated ${fmtDateTime(new Date().toISOString())} by ${esc(me.full_name)} · EPOCH Team Management</div>
    </div>`;
    setTimeout(() => window.print(), 300);
  }

  // ---------- CSV export ----------
  function downloadCSV(name, rows) {
    const cell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const blob = new Blob(["﻿" + rows.map((r) => r.map(cell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" });
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: name });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  // ---------- Notifications ----------
  let notifs = [];
  async function loadNotifications() {
    if (!me) return;
    const { data } = await sb.from("notifications").select("*").order("created_at", { ascending: false }).limit(40);
    notifs = data || [];
    const unread = notifs.filter((n) => !n.read_at).length;
    $$(".bell-count").forEach((b) => { b.textContent = unread > 9 ? "9+" : unread; b.classList.toggle("hidden", !unread); });
    if (navigator.setAppBadge) (unread ? navigator.setAppBadge(unread) : navigator.clearAppBadge()).catch(() => {});
    renderNotifPanel();
  }
  function renderNotifPanel() {
    $("#notif-list").innerHTML = notifs.length ? notifs.map((n) => `<li class="${n.read_at ? "" : "unread"}" data-notif="${n.id}">
      <div><b>${esc(n.title)}</b>${n.body ? `<div class="muted">${esc(n.body)}</div>` : ""}<div class="when">${fmtDateTime(n.created_at)}</div></div></li>`).join("")
      : `<li class="empty">You're all caught up.</li>`;
  }
  $$(".bell").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); $("#notif-panel").classList.toggle("hidden"); }));
  document.addEventListener("click", (e) => { if (!e.target.closest("#notif-panel")) $("#notif-panel").classList.add("hidden"); });
  $("#notif-list").addEventListener("click", async (e) => {
    const li = e.target.closest("[data-notif]");
    if (!li) return;
    const n = notifs.find((x) => x.id === li.dataset.notif);
    $("#notif-panel").classList.add("hidden");
    if (!n.read_at) await sb.from("notifications").update({ read_at: new Date().toISOString() }).eq("id", n.id);
    if (n.link) { if (location.hash === n.link) route(); else location.hash = n.link; }
    loadNotifications();
  });
  $("#notif-readall").addEventListener("click", async (e) => {
    e.stopPropagation();
    await sb.from("notifications").update({ read_at: new Date().toISOString() }).is("read_at", null);
    loadNotifications();
  });
  setInterval(loadNotifications, 60000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { loadNotifications(); refreshBadges(); } });

  // ---------- New versions ----------
  // Each publish stamps a version into index.html and version.json. When a newer one is online,
  // the app loads it: straight away when you come back to the app, or with a "Reload" bar.
  const APP_VERSION = document.querySelector('meta[name="app-version"]')?.content || "";
  (() => {  // drop the ?v= used to fetch a fresh copy
    const u = new URL(location.href);
    if (u.searchParams.has("v")) { u.searchParams.delete("v"); history.replaceState(null, "", u.pathname + u.search + u.hash); }
  })();
  function loadVersion(v) { location.replace(location.pathname + "?v=" + encodeURIComponent(v) + location.hash); }
  async function checkVersion(comingBack) {
    if (!APP_VERSION || APP_VERSION.startsWith("__")) return;  // local copy, not published
    try {
      const r = await fetch("version.json?t=" + Date.now(), { cache: "no-store" });
      if (!r.ok) return;
      const { version } = await r.json();
      if (!version || version === APP_VERSION) return;
      if (comingBack && !modal.open) return loadVersion(version);
      if ($("#update-bar")) return;
      const bar = document.createElement("div");
      bar.id = "update-bar";
      bar.innerHTML = `<span>A new version of the app is ready.</span><button class="btn sm primary">Reload</button>`;
      bar.querySelector("button").onclick = () => loadVersion(version);
      document.body.append(bar);
    } catch (_) {}
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) checkVersion(true); });
  setInterval(() => { if (!document.hidden) checkVersion(false); }, 5 * 60 * 1000);
  checkVersion(false);

  // ---------- Phone notifications (Web Push) ----------
  const PUSH_FN = CFG.supabaseUrl + "/functions/v1/send-push";
  const UA = navigator.userAgent;
  const isIOS = /iphone|ipad|ipod/i.test(UA) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  // iPhone web push needs iOS 16.4+
  const iosTooOld = (() => {
    const m = UA.match(/OS (\d+)_(\d+)/);
    if (!isIOS || !m) return false;
    const major = +m[1], minor = +m[2];
    return major < 16 || (major === 16 && minor < 4);
  })();
  // Browsers built into WhatsApp, Facebook, Instagram etc. can't receive notifications
  const inAppBrowser = /FBAN|FBAV|FB_IAB|Instagram|WhatsApp|Line\/|Snapchat|TikTok|; wv\)/i.test(UA);
  let pushIsOn = false;
  const isInstalled = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const swReady = "serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")
    ? navigator.serviceWorker.register("sw.js").catch((e) => { console.warn("Service worker not registered", e); return null; })
    : Promise.resolve(null);

  async function currentSub() {
    const reg = await swReady;
    return reg ? reg.pushManager.getSubscription() : null;
  }
  // "on" | "off" | "denied" | "in-app" | "ios-old" | "ios-install" | "unsupported"
  async function pushState() {
    let st;
    if (inAppBrowser) st = "in-app";
    else if (iosTooOld) st = "ios-old";
    else if (isIOS && !isInstalled()) st = "ios-install";
    else if (!pushSupported() || !(await swReady)) st = "unsupported";
    else if (Notification.permission === "denied") st = "denied";
    else st = Notification.permission === "granted" && (await currentSub()) ? "on" : "off";
    pushIsOn = st === "on";
    return st;
  }
  const b64ToBytes = (b64) => {
    const s = atob((b64 + "=".repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(s, (c) => c.charCodeAt(0));
  };
  async function saveSub(sub) {
    const j = sub.toJSON();
    const { error } = await sb.rpc("save_push_subscription", { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_user_agent: navigator.userAgent });
    if (error) throw error;
  }
  async function enablePush() {
    const state = await pushState();
    if (state === "ios-install") return iosHelp();
    if (state === "in-app") return inAppHelp();
    if (state === "ios-old") return toast("This iPhone needs iOS 16.4 or newer for pop-up notifications. You'll still get alerts inside the app.", true);
    if (state === "unsupported") return toast("This browser can't show pop-up notifications. On Android use Chrome; on iPhone add the app to your Home Screen. You'll still get alerts inside the app.", true);
    if (Notification.permission !== "granted" && (await Notification.requestPermission()) !== "granted") {
      return toast("Notifications are blocked. Allow them in your phone's settings for this app.", true);
    }
    try {
      const reg = await swReady;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        const { publicKey } = await (await fetch(PUSH_FN)).json();
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) });
      }
      await saveSub(sub);
      pushIsOn = true;
      toast("Notifications are on for this device");
      return true;
    } catch (err) {
      console.error(err);
      toast("Couldn't turn on notifications: " + (err.message || err), true);
    }
  }
  async function disablePush() {
    const sub = await currentSub();
    if (sub) { await sb.rpc("remove_push_subscription", { p_endpoint: sub.endpoint }); await sub.unsubscribe(); }
    toast("Notifications are off for this device");
  }
  async function unlinkThisDevice() {
    const sub = await currentSub();
    if (sub) await sb.rpc("remove_push_subscription", { p_endpoint: sub.endpoint });
  }
  // After sign-in: make sure this device sends to whoever is signed in now.
  // If the phone dropped its push registration (it happens), quietly make a new one.
  async function syncPush() {
    try {
      const st = await pushState();
      if (st === "on") return saveSub(await currentSub());
      if (st === "off" && Notification.permission === "granted") {
        const reg = await swReady;
        const { publicKey } = await (await fetch(PUSH_FN)).json();
        const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) });
        await saveSub(sub);
        pushIsOn = true;
      }
    } catch (e) { console.warn(e); }
  }
  function inAppHelp() {
    openForm({
      title: "Open in your phone's browser", submit: "OK",
      fields: [{ type: "note", html: `This page is open inside another app (like WhatsApp or Facebook), which can't show notifications.
        <ol style="margin:8px 0 0 18px;padding:0;line-height:1.7"><li>Tap the <b>⋮</b> or <b>…</b> menu at the top</li><li>Choose <b>Open in Chrome</b> (Android) or <b>Open in Safari</b> (iPhone)</li><li>Sign in and tap <b>Turn on</b> there</li></ol>` }],
      onSubmit: async () => {},
    });
  }

  // ---------- Live alerts (any phone or browser, while the app is open) ----------
  // ------------------------------------------------------------------
  // Team chat: channels + private messages, live
  // ------------------------------------------------------------------
  let chatDir = {};          // id -> { id, full_name, job_title, role, avatar_url } (active team, no private details)
  let chatRooms = [];
  let chatRoom = null;       // the chat open right now
  let chatMsgs = [];
  const chatFileUrls = new Map();
  const isTouch = matchMedia("(pointer: coarse)").matches;
  const chatName = (id) => chatDir[id]?.full_name || people[id]?.full_name || "Former member";
  const firstName = (id) => chatName(id).split(" ")[0];
  const mentionTag = (id) => firstName(id).replace(/\W/g, "");
  const roomTitle = (r) => r.kind === "channel" ? r.name : chatName(r.other_user);
  const roomIcon = (r) => r.kind === "channel"
    ? `<span class="avatar chat-hash">${r.admins_only ? "🔒" : "#"}</span>`
    : avatar(chatDir[r.other_user] || { id: r.other_user, full_name: chatName(r.other_user) });
  const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
  const clock = (d) => new Date(d).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  function shortTime(d) {
    if (!d) return "";
    const y = new Date(); y.setDate(y.getDate() - 1);
    if (sameDay(d, new Date())) return clock(d);
    if (sameDay(d, y)) return "Yesterday";
    return new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  }
  function dayLabel(d) {
    const y = new Date(); y.setDate(y.getDate() - 1);
    if (sameDay(d, new Date())) return "Today";
    if (sameDay(d, y)) return "Yesterday";
    return new Date(d).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  }

  // Message text: links, @mentions, *bold*, line breaks
  function chatText(s) {
    const mine = mentionTag(me.id).toLowerCase();
    return esc(s || "")
      .replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g, '<a href="$1" target="_blank" rel="noopener">$1</a>')
      .replace(/(^|[\s(])@(\w+)/g, (_m, pre, name) =>
        `${pre}<span class="chat-mention${[mine, "everyone", "all"].includes(name.toLowerCase()) ? " is-me" : ""}">@${name}</span>`)
      .replace(/\*([^*\n]+)\*/g, "<b>$1</b>")
      .replace(/\n/g, "<br>");
  }

  async function loadChatDir() {
    const rows = await q(sb.rpc("chat_directory"));
    chatDir = Object.fromEntries((rows || []).map((p) => [p.id, p]));
  }
  async function refreshChatBadge() {
    const { data } = await sb.rpc("chat_overview");
    const rooms = data || [];
    setBadge("chat", rooms.reduce((a, r) => a + Number(r.unread || 0), 0));
    return rooms;
  }

  VIEWS.chat = async (el, roomId) => {
    const [rooms] = await Promise.all([q(sb.rpc("chat_overview")), loadChatDir()]);
    chatRooms = rooms || [];
    setBadge("chat", chatRooms.reduce((a, r) => a + Number(r.unread || 0), 0));
    const room = chatRooms.find((r) => r.room_id === roomId) || null;
    chatRoom = room; chatMsgs = [];
    document.body.classList.toggle("chat-open", !!room);

    el.innerHTML = `<div class="chat ${room ? "has-room" : ""}">
      <aside class="chat-side">
        <div class="chat-side-head">
          <input type="search" id="chat-search" placeholder="Search chats and people" autocomplete="off" />
          ${isAdmin() ? `<button class="btn sm" data-act="newch" title="Make a new channel">+ Channel</button>` : ""}
        </div>
        <div class="chat-list" id="chat-list"></div>
      </aside>
      <section class="chat-pane">${room ? chatPaneHTML(room) : roomId
        ? `<div class="chat-empty"><div class="chat-empty-ico">🔒</div><b>This chat isn't available</b><div class="muted">It may have been deleted, or it's for admins only.</div></div>`
        : `<div class="chat-empty"><div class="chat-empty-ico">💬</div><b>EPOCH team chat</b><div class="muted">Pick a channel or a person to start talking.<br>In a channel, type <b>@name</b> to alert someone${isAdmin() ? ", or <b>@everyone</b> to alert the whole team" : ""}.</div></div>`}</section>
    </div>`;
    renderChatList();
    $("#chat-search").oninput = (e) => renderChatList(e.target.value);

    const H = {
      dm: async (uid) => { const id = await q(sb.rpc("chat_open_direct", { p_other: uid })); location.hash = "#/chat/" + id; },
      newch: () => channelForm(null),
      editch: () => channelForm(room),
      medit: (id) => editChatMessage(chatMsgs.find((m) => m.id === id)),
      mdel: (id) => deleteChatMessage(chatMsgs.find((m) => m.id === id)),
    };
    el.onclick = (e) => {
      const b = e.target.closest("[data-act]");
      if (b && H[b.dataset.act]) { e.preventDefault(); return H[b.dataset.act](b.dataset.id, b); }
      const msg = e.target.closest(".msg");   // phones: tap a message to show edit/delete
      if (isTouch && msg && !e.target.closest("a, button")) {
        $$(".msg.show-tools", el).forEach((x) => x !== msg && x.classList.remove("show-tools"));
        msg.classList.toggle("show-tools");
      }
    };
    if (!room) return;

    const box = $("#chat-msgs");
    box.dataset.stick = "1";
    box.onscroll = () => { box.dataset.stick = box.scrollHeight - box.scrollTop - box.clientHeight < 80 ? "1" : "0"; };
    const input = $("#chat-input");
    const grow = () => { input.style.height = "auto"; input.style.height = Math.min(input.scrollHeight, 140) + "px"; };
    input.oninput = () => { grow(); mentionSuggest(input); };
    input.onkeydown = (e) => {
      const list = $("#chat-mentions");
      if (!list.classList.contains("hidden") && (e.key === "Enter" || e.key === "Tab")) {
        e.preventDefault(); list.querySelector("button")?.click(); return;
      }
      if (e.key === "Escape") list.classList.add("hidden");
      if (e.key === "Enter" && !e.shiftKey && !isTouch) { e.preventDefault(); $("#chat-compose").requestSubmit(); }
    };
    $("#chat-compose").onsubmit = (e) => { e.preventDefault(); sendChat(room.room_id, input, grow); };
    $("#chat-file").onchange = (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) sendChatFile(room.room_id, f, input, grow); };
    if (!isTouch) input.focus();
    await loadChatMessages(room.room_id);
  };

  function renderChatList(filter = $("#chat-search")?.value || "") {
    const listEl = $("#chat-list"); if (!listEl) return;
    const f = filter.trim().toLowerCase();
    const match = (s) => !f || (s || "").toLowerCase().includes(f);
    const active = chatRoom?.room_id;
    const item = (r) => {
      const prev = r.last_body || (r.last_file ? "📎 " + r.last_file : r.kind === "channel" ? r.description || "" : "Say hello 👋");
      const who = r.last_sender && (r.last_body || r.last_file)
        ? r.last_sender === me.id ? "You: " : r.kind === "channel" ? firstName(r.last_sender) + ": " : "" : "";
      const n = Number(r.unread);
      return `<a class="chat-item${r.room_id === active ? " active" : ""}${n ? " unread" : ""}" href="#/chat/${r.room_id}">
        ${roomIcon(r)}<div class="chat-item-text">
          <div class="chat-item-top"><span class="chat-item-name">${esc(roomTitle(r))}</span><span class="chat-item-time">${shortTime(r.last_message_at)}</span></div>
          <div class="chat-item-bottom"><span class="chat-item-prev">${esc(who + prev)}</span>${n ? `<span class="badge">${n > 99 ? "99+" : n}</span>` : ""}</div>
        </div></a>`;
    };
    const channels = chatRooms.filter((r) => r.kind === "channel" && match(r.name))
      .sort((a, b) => (b.name === "General") - (a.name === "General") || a.admins_only - b.admins_only || a.name.localeCompare(b.name));
    const dms = chatRooms.filter((r) => r.kind === "direct" && match(roomTitle(r)))
      .sort((a, b) => (b.last_message_at || "").localeCompare(a.last_message_at || ""));
    const withDm = new Set(chatRooms.filter((r) => r.kind === "direct").map((r) => r.other_user));
    const others = Object.values(chatDir).filter((p) => p.id !== me.id && !withDm.has(p.id) && match(p.full_name));
    listEl.innerHTML = [
      channels.length ? `<div class="chat-sec">Channels</div>${channels.map(item).join("")}` : "",
      dms.length ? `<div class="chat-sec">Direct messages</div>${dms.map(item).join("")}` : "",
      others.length ? `<div class="chat-sec">Message someone</div>${others.map((p) =>
        `<button class="chat-item" data-act="dm" data-id="${p.id}">${avatar(p)}<div class="chat-item-text"><div class="chat-item-name">${esc(p.full_name)}</div><div class="chat-item-prev">${esc(p.job_title || "")}</div></div></button>`).join("")}` : "",
    ].join("") || `<div class="empty">Nothing matches “${esc(filter)}”</div>`;
  }

  function chatPaneHTML(r) {
    const other = r.kind === "direct" ? chatDir[r.other_user] : null;
    const sub = r.kind === "channel" ? r.description || (r.admins_only ? "Admins only" : "Everyone") : other?.job_title || "";
    return `<header class="chat-head">
        <a class="icon-btn chat-back" href="#/chat" aria-label="Back to chats">←</a>
        ${roomIcon(r)}
        <div class="chat-head-text"><div class="chat-head-name">${r.kind === "channel" ? "# " : ""}${esc(roomTitle(r))}</div><div class="muted">${esc(sub)}${r.admins_only ? " · 🔒 admins only" : ""}</div></div>
        ${r.kind === "channel" && isAdmin() ? `<button class="btn sm" data-act="editch">Edit</button>` : ""}
      </header>
      <div class="chat-msgs" id="chat-msgs"><div class="loading">Loading…</div></div>
      <div class="chat-mentions hidden" id="chat-mentions"></div>
      <form class="chat-compose" id="chat-compose">
        <label class="icon-btn chat-attach" title="Send a photo or file">📎<input type="file" id="chat-file" hidden /></label>
        <textarea id="chat-input" rows="1" maxlength="4000" enterkeyhint="send" placeholder="Message ${r.kind === "channel" ? "#" + esc(r.name) : esc(firstName(r.other_user))}"></textarea>
        <button class="btn primary chat-send" type="submit" aria-label="Send">➤</button>
      </form>`;
  }

  async function loadChatMessages(roomId) {
    const rows = await q(sb.from("chat_messages").select("*").eq("room_id", roomId).order("created_at", { ascending: false }).limit(300));
    if (chatRoom?.room_id !== roomId) return;
    chatMsgs = (rows || []).sort((a, b) => a.created_at.localeCompare(b.created_at));
    renderChatMessages(true);
    markChatRead(roomId);
  }

  function msgHTML(m, prev) {
    const mine = m.sender_id === me.id;
    const inChannel = chatRoom?.kind === "channel";
    const grouped = prev && prev.sender_id === m.sender_id && sameDay(prev.created_at, m.created_at)
      && new Date(m.created_at) - new Date(prev.created_at) < 5 * 60e3;
    const canEdit = mine && !m.deleted_at && m.body;
    const canDel = !m.deleted_at && (mine || (isAdmin() && inChannel));
    const sender = chatDir[m.sender_id] || { id: m.sender_id, full_name: chatName(m.sender_id) };
    const showWho = inChannel && !mine;
    const body = m.deleted_at
      ? `<div class="msg-deleted">🚫 This message was deleted</div>`
      : (m.file_path ? fileHTML(m) : "") + (m.body ? `<div class="msg-text">${chatText(m.body)}</div>` : "");
    return (!prev || !sameDay(prev.created_at, m.created_at) ? `<div class="chat-day"><span>${dayLabel(m.created_at)}</span></div>` : "") +
      `<div class="msg${mine ? " mine" : ""}${grouped ? " grouped" : ""}" data-id="${m.id}">
        ${showWho ? `<div class="msg-avatar">${grouped ? "" : avatar(sender)}</div>` : ""}
        <div class="msg-main">
          ${showWho && !grouped ? `<div class="msg-name">${esc(sender.full_name)}</div>` : ""}
          <div class="msg-bubble">${body}<span class="msg-meta">${m.edited_at && !m.deleted_at ? "edited · " : ""}${clock(m.created_at)}</span></div>
        </div>
        ${canEdit || canDel ? `<div class="msg-tools">${canEdit ? `<button class="icon-btn" data-act="medit" data-id="${m.id}" title="Edit">✎</button>` : ""}${canDel ? `<button class="icon-btn" data-act="mdel" data-id="${m.id}" title="Delete">🗑</button>` : ""}</div>` : ""}
      </div>`;
  }

  function fileHTML(m) {
    const p = esc(m.file_path);
    if (/^image\/(jpeg|png|webp|gif)$/.test(m.file_type || "")) return `<a class="msg-img" data-file="${p}" target="_blank" rel="noopener"><img data-file="${p}" alt="${esc(m.file_name || "Photo")}" /></a>`;
    return `<a class="msg-file" data-file="${p}" target="_blank" rel="noopener"><span class="msg-file-ico">📄</span><span class="msg-file-text"><b>${esc(m.file_name || "File")}</b><small>${m.file_size ? fmtSize(m.file_size) + " · " : ""}tap to open</small></span></a>`;
  }
  function chatFileUrl(path) {
    const c = chatFileUrls.get(path);
    if (c && Date.now() - c.at < 50 * 60e3) return c.url;
    const url = sb.storage.from("chat-files").createSignedUrl(path, 3600).then(({ data }) => data?.signedUrl || "");
    chatFileUrls.set(path, { url, at: Date.now() });
    return url;
  }
  function hydrateChatFiles(root) {
    $$("[data-file]", root).forEach(async (n) => {
      const url = await chatFileUrl(n.dataset.file);
      if (n.tagName === "IMG") {
        n.onload = () => { const b = $("#chat-msgs"); if (b?.dataset.stick === "1") b.scrollTop = b.scrollHeight; };
        n.src = url;
      } else n.href = url;
    });
  }

  function renderChatMessages(stick) {
    const box = $("#chat-msgs"); if (!box) return;
    box.innerHTML = chatMsgs.map((m, i) => msgHTML(m, chatMsgs[i - 1])).join("")
      || `<div class="chat-empty small"><div class="chat-empty-ico">👋</div><div class="muted">No messages yet. Say hello!</div></div>`;
    hydrateChatFiles(box);
    if (stick || box.dataset.stick === "1") box.scrollTop = box.scrollHeight;
  }

  // Add or update one message (from sending, or live from someone else)
  function addChatMessage(m) {
    if (!m || chatRoom?.room_id !== m.room_id) return;
    const box = $("#chat-msgs");
    const i = chatMsgs.findIndex((x) => x.id === m.id);
    if (i >= 0) {
      chatMsgs[i] = { ...chatMsgs[i], ...m };
      const old = box?.querySelector(`.msg[data-id="${m.id}"]`);
      if (old) {   // swap just this message (keeps photos in place)
        const tmp = document.createElement("div");
        tmp.innerHTML = msgHTML(chatMsgs[i], chatMsgs[i - 1]).replace(/^<div class="chat-day">.*?<\/div><\/div>/s, "");
        const fresh = tmp.querySelector(".msg");
        old.replaceWith(fresh); hydrateChatFiles(fresh);
      }
      return;
    }
    const last = chatMsgs[chatMsgs.length - 1];
    if (last && m.created_at < last.created_at) { chatMsgs.push(m); chatMsgs.sort((a, b) => a.created_at.localeCompare(b.created_at)); return renderChatMessages(); }
    chatMsgs.push(m);
    if (!box) return;
    if (chatMsgs.length === 1) return renderChatMessages(true);
    const stick = box.dataset.stick === "1" || m.sender_id === me.id;
    const tmp = document.createElement("div");
    tmp.innerHTML = msgHTML(m, last);
    hydrateChatFiles(tmp);
    box.append(...tmp.childNodes);
    if (stick) box.scrollTop = box.scrollHeight;
  }

  async function sendChat(roomId, input, grow) {
    const text = input.value.trim();
    if (!text) return;
    input.value = ""; grow(); $("#chat-mentions").classList.add("hidden");
    try {
      addChatMessage(await q(sb.from("chat_messages").insert({ room_id: roomId, body: text }).select().single()));
      scheduleChatListRefresh();
    } catch (_) { if (!input.value) { input.value = text; grow(); } }
    if (!isTouch) input.focus();
  }

  // Phone photos are shrunk before sending (faster on mobile data)
  async function shrinkPhoto(file) {
    if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 900 * 1024) return file;
    try {
      const img = await createImageBitmap(file);
      const k = Math.min(1, 1600 / Math.max(img.width, img.height));
      const c = document.createElement("canvas"); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.85));
      return blob && blob.size < file.size ? new File([blob], file.name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" }) : file;
    } catch (_) { return file; }
  }
  async function sendChatFile(roomId, original, input, grow) {
    const file = await shrinkPhoto(original);
    if (file.size > 10 * 1048576) return toast("Files can be up to 10 MB", true);
    const path = `${roomId}/${Date.now()}-${(file.name.replace(/[^\w.\-]+/g, "_") || "file").slice(-80)}`;
    toast(`Sending ${file.name}…`);
    const { error } = await sb.storage.from("chat-files").upload(path, file, { contentType: file.type || "application/octet-stream" });
    if (error) return toast(error.message, true);
    const caption = input.value.trim();   // anything typed goes with the file
    if (caption) { input.value = ""; grow(); }
    addChatMessage(await q(sb.from("chat_messages").insert({
      room_id: roomId, body: caption || null, file_path: path, file_name: file.name.slice(0, 200), file_type: file.type || null, file_size: file.size,
    }).select().single()));
    toast("Sent");
    scheduleChatListRefresh();
  }

  function editChatMessage(m) {
    if (!m) return;
    openForm({
      title: "Edit message", submit: "Save",
      fields: [{ name: "body", label: "Message", type: "textarea", value: m.body, required: !m.file_path, full: true }],
      onSubmit: async (d) => { addChatMessage(await q(sb.from("chat_messages").update({ body: d.body || null }).eq("id", m.id).select().single())); },
    });
  }
  async function deleteChatMessage(m) {
    if (!m) return;
    const mine = m.sender_id === me.id;
    if (!confirm(mine ? "Delete this message for everyone?" : `Remove ${firstName(m.sender_id)}'s message from the channel?`)) return;
    addChatMessage(await q(sb.from("chat_messages").update({ deleted_at: new Date().toISOString() }).eq("id", m.id).select().single()));
    toast("Message deleted");
  }

  function channelForm(r) {
    openForm({
      title: r ? `Edit #${r.name}` : "New channel", submit: r ? "Save" : "Make channel",
      fields: [
        { name: "name", label: "Channel name", value: r?.name, required: true, placeholder: "e.g. Kandy team" },
        { name: "description", label: "What it's for", value: r?.description, placeholder: "e.g. Daily updates from the Kandy area" },
        { name: "admins_only", label: "Who can see it", type: "select", value: r?.admins_only ? "yes" : "no",
          options: [["no", "Everyone in the team"], ["yes", "Admins (partners) only"]] },
      ],
      onSubmit: async (d) => {
        const row = { name: d.name.replace(/^#/, ""), description: d.description || null, admins_only: d.admins_only === "yes" };
        if (r) { await q(sb.from("chat_rooms").update(row).eq("id", r.room_id)); toast("Channel saved"); route(); }
        else { const n = await q(sb.from("chat_rooms").insert({ ...row, kind: "channel" }).select().single()); toast("Channel made"); location.hash = "#/chat/" + n.id; }
      },
      danger: r && { label: "Delete channel", confirm: `Delete #${r.name} and all its messages for everyone? This can't be undone.`,
        onClick: async () => { await q(sb.from("chat_rooms").delete().eq("id", r.room_id)); toast("Channel deleted"); location.hash = "#/chat"; } },
    });
  }

  // @mention suggestions while typing in a channel
  function mentionSuggest(input) {
    const list = $("#chat-mentions");
    const m = chatRoom?.kind === "channel" && input.value.slice(0, input.selectionStart).match(/(^|\s)@(\w*)$/);
    if (!m) return list.classList.add("hidden");
    const typed = m[2].toLowerCase();
    const opts = Object.values(chatDir).filter((p) => p.id !== me.id && (!chatRoom.admins_only || p.role === "admin"))
      .map((p) => ({ tag: mentionTag(p.id), label: p.full_name, p }))
      .concat(isAdmin() ? [{ tag: "everyone", label: "Everyone in this channel" }] : [])
      .filter((o) => o.tag.toLowerCase().startsWith(typed) || o.label.toLowerCase().includes(typed)).slice(0, 6);
    if (!opts.length) return list.classList.add("hidden");
    list.innerHTML = opts.map((o) => `<button type="button" data-tag="${esc(o.tag)}">${o.p ? avatar(o.p) : `<span class="avatar chat-hash">@</span>`}<span><b>@${esc(o.tag)}</b> <span class="muted">${esc(o.label)}</span></span></button>`).join("");
    list.classList.remove("hidden");
    list.onclick = (e) => {
      const b = e.target.closest("button"); if (!b) return;
      const at = input.selectionStart, before = input.value.slice(0, at).replace(/@(\w*)$/, "@" + b.dataset.tag + " ");
      input.value = before + input.value.slice(at);
      input.setSelectionRange(before.length, before.length);
      list.classList.add("hidden"); input.focus();
    };
  }

  // Reading a chat: clear its unread count and its alerts, and tell the server "I'm here" (no phone buzz while reading)
  let chatReadTimer = null;
  function markChatRead(roomId) {
    clearTimeout(chatReadTimer);
    chatReadTimer = setTimeout(async () => {
      if (document.visibilityState !== "visible" || chatRoom?.room_id !== roomId || document.body.dataset.view !== "chat") return;
      await sb.rpc("chat_mark_read", { p_room: roomId });
      const { data } = await sb.from("notifications").update({ read_at: new Date().toISOString() })
        .eq("user_id", me.id).eq("link", "#/chat/" + roomId).is("read_at", null).select("id");
      if (data?.length) loadNotifications();
      scheduleChatListRefresh();
    }, 400);
  }
  let chatListTimer = null;
  function scheduleChatListRefresh() {
    clearTimeout(chatListTimer);
    chatListTimer = setTimeout(async () => {
      const rooms = await refreshChatBadge();
      if ($("#chat-list")) { chatRooms = rooms; renderChatList(); }
    }, 300);
  }
  function onChatEvent(payload) {
    const m = payload.new;
    if (!m?.id) return;
    if (chatRoom?.room_id === m.room_id && document.body.dataset.view === "chat") {
      addChatMessage(m);
      if (m.sender_id !== me.id) markChatRead(m.room_id);
    }
    scheduleChatListRefresh();
  }
  setInterval(() => { if (me && chatRoom && document.body.dataset.view === "chat") markChatRead(chatRoom.room_id); }, 45000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && me && chatRoom && document.body.dataset.view === "chat") {
      loadChatMessages(chatRoom.room_id);   // catch up on anything missed while the phone was asleep
    }
  });

  let liveChannel = null;
  function startLive() {
    stopLive();
    if (!sb.channel) return;
    liveChannel = sb.channel("notifications-" + me.id)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "notifications", filter: `user_id=eq.${me.id}` }, (payload) => {
        loadNotifications(); refreshBadges();
        const n = payload.new || {};
        // A phone with push turned on already shows a pop-up; otherwise alert inside the app
        if (n.link && n.link === location.hash) return;   // already reading that chat
        if (document.visibilityState === "visible" && !pushIsOn) {
          toast(`🔔 ${n.title || "New notification"}${n.body ? " · " + n.body : ""}`);
          try { navigator.vibrate?.(200); } catch (_) {}
        }
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "chat_messages" }, onChatEvent)
      .subscribe();
  }
  function stopLive() {
    if (liveChannel) { sb.removeChannel(liveChannel); liveChannel = null; }
  }
  function iosHelp() {
    openForm({
      title: "Notifications on iPhone", submit: "OK",
      fields: [{ type: "note", html: `iPhone shows notifications only for apps on the Home Screen:
        <ol style="margin:8px 0 0 18px;padding:0;line-height:1.7"><li>Open this page in <b>Safari</b></li><li>Tap <b>Share</b> (the square with an arrow)</li><li>Tap <b>Add to Home Screen</b></li><li>Open <b>EPOCH Team</b> from the Home Screen and tap <b>Turn on</b> again</li></ol>` }],
      onSubmit: async () => {},
    });
  }

  // Dashboard invitation (until turned on or dismissed on this device)
  async function pushPrompt(el) {
    const state = await pushState();
    if (!["off", "ios-install", "in-app"].includes(state) || localStorage.getItem("epoch-push-dismissed")) return;
    if (!el.isConnected || $("#push-prompt", el)) return;
    const box = document.createElement("div");
    box.id = "push-prompt";
    box.className = "alert info push-prompt";
    box.innerHTML = `<div><b>Get notifications on this ${/android|iphone|ipad/i.test(navigator.userAgent) ? "phone" : "device"}</b><div>${isAdmin() ? "New sales, leave requests and sign-ups" : "New tasks, sale and leave decisions, payments and announcements"} will pop up even when the app is closed.</div></div>
      <div class="push-actions"><button class="btn sm primary" data-push="on">Turn on</button><button class="btn sm" data-push="later">Not now</button></div>`;
    el.prepend(box);
    if (state === "in-app") box.querySelector("[data-push=on]").textContent = "How to";
    box.querySelector("[data-push=on]").onclick = async () => { if (await enablePush()) box.remove(); };
    box.querySelector("[data-push=later]").onclick = () => { localStorage.setItem("epoch-push-dismissed", "1"); box.remove(); };
  }

  // Tapping a notification
  function openNotification(id, link) {
    if (id) sb.from("notifications").update({ read_at: new Date().toISOString() }).eq("id", id).is("read_at", null).then(() => loadNotifications());
    if (link) { if (location.hash === link) route(); else location.hash = link; }
  }
  function openNotificationFromURL() {
    const n = new URLSearchParams(location.search).get("n");
    if (!n) return;
    history.replaceState(null, "", location.pathname + location.hash);
    openNotification(n, null);
  }
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", (e) => {
      if (!me) return;
      if (e.data?.type === "push") { loadNotifications(); refreshBadges(); }
      if (e.data?.type === "open") openNotification(e.data.id, e.data.link);
      if (e.data?.type === "resync") syncPush();
    });
  }

  // ---------- Profile ----------
  VIEWS.profile = async (el) => {
    el.innerHTML = `<div class="grid-2">
      ${card("Personal details", `<div class="photo-row">
        <div class="photo-big">${avatar(me)}</div>
        <div><b>Profile photo</b><div class="muted" style="font-size:13px">Shown to your team next to your name.</div>
          <div class="push-actions" style="margin-top:8px">
            <label class="btn sm primary photo-pick">${me.avatar_url ? "Change photo" : "Add photo"}<input type="file" id="photo-input" accept="image/*" hidden /></label>
            ${me.avatar_url ? `<button class="btn sm" type="button" id="photo-remove">Remove</button>` : ""}
          </div></div>
      </div>
      <form id="profile-form" class="card-body modal-body" style="padding:20px;max-height:none">
        <label class="full">Email<input value="${esc(me.email)}" disabled /></label>
        <label>Full name<input name="full_name" value="${esc(me.full_name)}" required /></label>
        <label>Phone<input name="phone" value="${esc(me.phone)}" /></label>
        <label>Bank &amp; branch<input name="bank_name" value="${esc(me.bank_name)}" /></label>
        <label>Account number<input name="bank_account" value="${esc(me.bank_account)}" /></label>
        <div class="full"><button class="btn primary" type="submit">Save details</button></div>
      </form>`)}
      ${card("Account", `<div class="card-body">
        <p><b>Position:</b> ${esc(me.position)}</p>
        <p><b>Role:</b> ${isAdmin() ? "Administrator" : "Staff"}</p>
        ${isAdmin() ? `<p><b>Partner share:</b> ${Number(me.share_percent)}% of all approved sales</p>` : `<p><b>Commission rate:</b> ${Number(me.commission_rate)}%</p>`}
        <p><b>Joined:</b> ${fmtDate(me.joined_on)}</p>
        <button class="btn" data-act="pw">Change password</button>
      </div>`)}
      ${card("Notifications on this device", `<div class="card-body" id="push-card"><p class="muted">Checking…</p></div>`)}
    </div>`;
    renderPushCard();
    $("#photo-input").onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const pick = $(".photo-pick");
      pick.classList.add("disabled"); pick.firstChild.textContent = "Uploading…";
      try { await setPhoto(file); } catch (err) { console.error(err); toast("Couldn't upload the photo: " + (err.message || err), true); }
      route();
    };
    if ($("#photo-remove")) $("#photo-remove").onclick = async () => {
      if (!confirm("Remove your profile photo?")) return;
      await removePhoto(); route();
    };
    $("#profile-form").onsubmit = async (e) => {
      e.preventDefault();
      const d = readForm(e.target);
      await q(sb.from("profiles").update(d).eq("id", me.id));
      await loadPeople(); renderShell(); toast("Details saved");
    };
    bindActions(el, { pw: () => changePassword() });
  };

  // ---------- Profile photo ----------
  // Crops to a centred square and shrinks to 256×256 JPEG before upload (small and fast on phones)
  async function squareJPEG(file, size = 256) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error("This file isn't a photo the browser can read. Try a JPG or PNG.")); i.src = url; });
      const s = Math.min(img.naturalWidth, img.naturalHeight);
      const c = document.createElement("canvas"); c.width = c.height = size;
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, size, size);
      ctx.drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, size, size);
      return await new Promise((ok, bad) => c.toBlob((b) => (b ? ok(b) : bad(new Error("Couldn't process the photo"))), "image/jpeg", 0.85));
    } finally { URL.revokeObjectURL(url); }
  }
  const photoPath = (u) => u ? decodeURIComponent(u.split("/object/public/avatars/")[1] || "") : "";
  async function setPhoto(file) {
    if (!/^image\//.test(file.type || "image/")) throw new Error("Please choose a photo");
    const blob = await squareJPEG(file);
    const path = `${me.id}/${Date.now()}.jpg`;
    const { error } = await sb.storage.from("avatars").upload(path, blob, { contentType: "image/jpeg", cacheControl: "31536000" });
    if (error) throw error;
    const url = sb.storage.from("avatars").getPublicUrl(path).data.publicUrl;
    const old = photoPath(me.avatar_url);
    await q(sb.from("profiles").update({ avatar_url: url }).eq("id", me.id));
    if (old) sb.storage.from("avatars").remove([old]);
    await loadPeople(); renderShell();
    toast("Profile photo updated");
  }
  async function removePhoto() {
    const old = photoPath(me.avatar_url);
    await q(sb.from("profiles").update({ avatar_url: null }).eq("id", me.id));
    if (old) await sb.storage.from("avatars").remove([old]);
    await loadPeople(); renderShell();
    toast("Profile photo removed");
  }

  async function renderPushCard() {
    const box = $("#push-card");
    if (!box) return;
    const state = await pushState();
    const text = {
      on: "<b class=\"green\">On.</b> You'll get a notification on this device for new tasks, approvals, payments and announcements, even when the app is closed.",
      off: "<b>Off.</b> Turn on to get notifications on this device even when the app is closed.",
      denied: "<b class=\"red\">Blocked.</b> Notifications are blocked for this app. Allow them in your phone's settings (Settings → Apps → Chrome/EPOCH Team → Notifications), then come back here.",
      "ios-install": "On iPhone, notifications work only after you add the app to your Home Screen.",
      "in-app": "This page is open inside another app (like WhatsApp), which can't show notifications. Open it in Chrome or Safari.",
      "ios-old": "This iPhone needs <b>iOS 16.4 or newer</b> for pop-up notifications (Settings → General → Software Update). Until then you'll get alerts inside the app while it's open.",
      unsupported: "This browser can't show pop-up notifications. On Android use Chrome; on iPhone add the app to your Home Screen. You'll still get alerts inside the app while it's open.",
    }[state];
    box.innerHTML = `<p>${text}</p><div class="push-actions">
      ${state === "off" ? `<button class="btn primary" data-push="on">Turn on</button>` : ""}
      ${state === "ios-install" ? `<button class="btn primary" data-push="ios">How to</button>` : ""}
      ${state === "in-app" ? `<button class="btn primary" data-push="inapp">How to</button>` : ""}
      ${state === "on" ? `<button class="btn" data-push="test">Send a test</button><button class="btn" data-push="off">Turn off</button>` : ""}
    </div>`;
    const act = (k, fn) => { const b = box.querySelector(`[data-push=${k}]`); if (b) b.onclick = async () => { b.disabled = true; try { await fn(); } finally { renderPushCard(); } }; };
    act("on", enablePush);
    act("off", disablePush);
    act("ios", iosHelp);
    act("inapp", inAppHelp);
    act("test", async () => {
      await q(sb.rpc("send_test_notification"));
      toast("Test sent. It should pop up in a few seconds.");
    });
  }

  function changePassword(fromReset = false) {
    openForm({
      title: fromReset ? "Set a new password" : "Change password", submit: "Update password",
      fields: [
        { name: "password", label: "New password", type: "password", required: true, full: true },
        { name: "confirm", label: "Confirm new password", type: "password", required: true, full: true },
      ],
      onSubmit: async (d) => {
        if (d.password.length < 8) { toast("Password must be at least 8 characters", true); throw new Error("short"); }
        if (d.password !== d.confirm) { toast("Passwords do not match", true); throw new Error("mismatch"); }
        await q(sb.auth.updateUser({ password: d.password }));
        toast("Password updated");
      },
    });
  }
})();
