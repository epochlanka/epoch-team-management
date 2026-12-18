# EPOCH Team Management Tool

A web app (HTML, CSS and JavaScript) with a PostgreSQL database on Supabase. It works on computers and phones, and can be installed on a phone's home screen.

- **Supabase project:** `epoch-team-management` (Mumbai)
- **Admins:** listed in the `admin_emails` table in the database

## Features

| | Admins | Staff |
|---|---|---|
| **Dashboard** | Who's present today, task progress, hours, sales, commission, latest work, top sellers, pending approvals | Check in/out, own tasks, days present, sales, commission, latest payment |
| **Announcements** | Post, edit, pin, delete (everyone is notified) | Read |
| **Team chat** 💬 | Channels (**# General**, **# Sales**, **🔒 Partners** for admins only) and private one-to-one messages, live. Send photos and files (up to 10 MB). **@name** alerts one person, **@everyone** alerts the whole channel. Make, rename or delete channels; remove any message in a channel | Same channels (except admin-only ones) and private messages. Edit or delete own messages |
| **Staff** | **Add staff** (creates their login: email + starting password); set a new password if they forget it; **remove** people (deleted completely if they have no sales or payments, otherwise their login is blocked and their sales and payslips are kept); manage **job roles** (e.g. Sales Assistant, Developer) with a default commission %; set access, status, commission %; **print a monthly report** for each person | — |
| **Monthly tasks** | Create, assign, edit | Update status and progress |
| **Work logs** | See everyone's daily updates | Write daily updates |
| **Attendance** | Who's in today, monthly days present, fix records | Check in / check out (the server records the time) |
| **Leave** | Approve or reject requests; see who is on leave | Request leave, cancel a pending request, see days taken this year |
| **Sales & commission** | Approve or reject sales; record sales for staff | Record sales (5% commission once approved) |
| **Remaining payments** | Sales shows **all sales** by default, each with *Paid LKR X · N payments* and *Remaining LKR Y*. Clients can pay step by step: **Add payment** (date + amount, how they paid, note). The **Remaining Payments** page lists every sale not fully paid and the latest payments; dashboard reminder | See what's paid and remaining on their own sales |
| **Payroll** | Calculate monthly commission, add bonus or deductions, **set any pay amount** (replaces the calculated one), **add a payment by hand** (e.g. a salary), **change or remove partner shares** (0% = no share), mark paid, payslips, **export CSV** | View and print payslips |
| **Documents** | Upload and view any staff member's files | Upload and view own files (contract, NIC, CV…) |
| **Notifications** 🔔 | New sign-ups, sales, leave requests, completed tasks | New tasks, sale or leave decisions, payments, announcements |
| **Profile photos** | Add or change own photo (My Profile); shown next to names everywhere | Same |
| **Live alerts** | New notifications pop up inside the app the moment they happen, on any phone or browser | Same |
| **Phone notifications** 📱 | Pop-up notifications on the phone (or computer) even when the app is closed. Turn on from the dashboard or **My Profile → Notifications on this device** (with a **Send a test** button) | Same |
| **Activity log** | Who changed what, and when | — |

All the rules are enforced in the database, not just in the screens. For example:
- Staff only see their own data.
- Staff can't approve their own sales or leave.
- Staff can't change their own commission rate.
- Check-in times come from the server clock.
- Once a month's pay is marked paid, that payment and its sales are locked.
- Private chat messages can only be read by the two people in them, not even by admins.

## How money is split

The split is done on each month's **approved sales**:

| Sale of LKR 100,000 | Share | Amount |
|---|---|---|
| Hishma (partner) | 20% | 20,000 |
| Ravindu (partner) | 20% | 20,000 |
| Hansa (partner) | 20% | 20,000 |
| EPOCH company | 40% | 40,000 |
| ↳ Sales assistant commission (5% of the sale, paid from the company's part) | | −5,000 |
| ↳ **Company keeps** | 35% | **35,000** |

- If a partner makes the sale, there's no commission, so the company keeps the full 40%.
- Partner percentages can be changed on the Staff page, but they can't add up to more than 100%.
- **Payroll → Calculate payroll** creates one payment row per partner (their share) and one per sales assistant (their commission).
- Once a payment is **marked paid** its amount is locked. To fix a mistake: **Edit → Mark as unpaid**, change it, and mark it paid again. Unpaid rows can be deleted.
- Every payroll action (paid, unpaid, edited, bonus/deductions changed, deleted) alerts the **other admins**, and the person is told when they're paid or their payment is reopened.

## Database files

1. `database/schema.sql`: profiles, tasks, work logs, sales, payroll, activity log
2. `database/002_full_features.sql`: attendance, leave, announcements, notifications, documents
3. `database/003_partner_shares.sql`: partner shares (20% each), company split, payroll for partners
4. `database/004_job_roles_admin_accounts.sql`: job roles; accounts created by admins are active straight away
5. `database/005_push_notifications.sql`: phone push notifications (devices table, trigger that calls `send-push`)
6. `database/006_profile_photos_live_alerts.sql`: profile photos (`avatars` bucket) and live in-app alerts
7. `database/007_payroll_alerts.sql`: paid payments locked; every payroll action alerts the other admins
8. `database/008_team_chat.sql`: team chat (channels, private messages, files)
9. `database/009_custom_pay.sql`: admins set pay amounts, add payments by hand, change or remove partner shares
10. `database/010_client_payments.sql`: money received from clients, and what they still owe
11. `database/011_remaining_wording.sql`: alerts say "remaining" instead of "owed"

Server functions (in `supabase/functions/`):
- `send-push`: sends each new notification to the person's phones. Its keys are created on first use and kept in Supabase Vault.
- `admin-users`: It creates, removes and restores logins and sets passwords, and only works for active admins.

All eleven have already been applied to the Supabase project. To set up a fresh project, run them in this order in the Supabase SQL Editor.

**Add another admin** (SQL Editor):
```sql
insert into public.admin_emails (email) values ('ravindu@example.com');
```

## Which phones get pop-up notifications

| Phone | Pop-up notifications |
|---|---|
| Android: Chrome, Samsung Internet, Firefox, Edge | Yes |
| iPhone with iOS 16.4 or newer | Yes, after **Share → Add to Home Screen** and opening it from there |
| iPhone older than iOS 16.4 | No (Apple doesn't allow it); live alerts inside the app instead |
| A link opened inside WhatsApp / Facebook / Instagram | No; the app shows how to open it in Chrome or Safari |

## Running it

- **On this computer:** `./start.sh`, then open http://localhost:8080. Phones on the same Wi-Fi can use the address it prints.
- **Online, for everyone (GitHub Pages):** every push to the `main` branch publishes the website files automatically (see `.github/workflows/pages.yml`). Only `index.html`, `manifest.webmanifest`, `css/`, `js/` and `images/` go online. Then, in Supabase → **Authentication → URL Configuration**:
  - set **Site URL** to the new address;
  - add the same address under **Redirect URLs**.

  This makes password-reset emails open the app.
- **Updates reach everyone automatically:** each publish stamps a version number into the page. Reloading always gets the newest version, and an open app switches to it by itself when someone comes back to it (or shows a **Reload** bar).
- **Turn off self sign-up** (recommended): Supabase → **Authentication → Sign In / Providers** → switch off **Allow new users to sign up**. Admins can still add staff from the app.

## Files

- `index.html`: page structure
- `css/styles.css`: design, including the phone layout
- `js/app.js`: app logic
- `js/config.js`: Supabase connection settings (publishable key only)
- `images/`: logo, tab icon and home-screen icons
- `manifest.webmanifest`: lets phones install it as an app
- `sw.js`: shows push notifications on the phone
- `database/`: SQL files
- `dev/`: test kit with fake sample data (`dev/serve-test.sh`, then open http://localhost:8093/test.html?role=admin). Not published.
- `old-local-version/`: the first browser-only version (can be deleted)
