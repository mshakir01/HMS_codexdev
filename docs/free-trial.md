# Free trial (3 days by default)

## How it works
1. A visitor opens the platform website (`/`, `/pricing` or `/login`) and clicks **Start Free 3-Day Trial**.
2. They fill in clinic name, owner, email, WhatsApp phone, city, type (Clinic / Hospital / Lab / Pharmacy) and a password, and pass the CAPTCHA.
3. A 6-digit code goes to their email and WhatsApp (whichever is set up). It expires in 10 minutes; 5 tries; up to 3 new codes.
4. With the right code, HMS creates the clinic, its address (from the name) and the owner as **Primary Clinic Admin**, loads sample data if they ticked the box, and signs them in.

One trial per email, phone and clinic name, for good (also after a trial is deleted). Sign-ups are rate-limited per network.

## During the trial
- Every built module is on. Limits: 3 staff accounts besides the owner, 50 patient records (sample patients don't count). Change them under **Super Admin → Trials → Settings** (applies to new trials).
- Printouts carry a large faint **TRIAL** mark. CSV / Excel export and bulk reminders are blocked.
- A banner shows the time left; the owner gets a short welcome guide and can load or clear sample data.
- Reminders (email + WhatsApp): welcome, 24 hours before the end, 2 hours before, at the end, and a warning before the data is deleted. The server checks every 10 minutes; no cron needed.

## When it ends
- The account becomes read-only (sign-in and viewing work; nothing can be added or changed). Online booking on the clinic website closes.
- The owner sees **Upgrade to continue**: plans, your bank / JazzCash / Easypaisa details, and a form for the transaction ID.
- You approve the payment under **Trials → Upgrade payments**: the clinic becomes paid at once, limits are removed, nothing is lost.
- Not upgraded: data is deleted automatically after 15 days (warning 3 days before).

## Super Admin → Trials
Numbers (sign-ups, active, converted, conversion rate), every trial with contact, dates, time left, usage and status, and actions: extend +1 to +7 days, end now, convert to a paid plan, block / unblock, delete.

## Settings to add in hPanel (Environment variables)
| Name | Value |
|---|---|
| `SMTP_HOST` | `smtp.hostinger.com` (for a Hostinger mailbox) |
| `SMTP_PORT` | `465` |
| `SMTP_USER` | the mailbox, e.g. `no-reply@codexdevs.tech` |
| `SMTP_PASS` | that mailbox’s password |
| `MAIL_FROM` | `HMS <no-reply@codexdevs.tech>` |
| `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY` | from Cloudflare → Turnstile → Add widget (domain `hmc.codexdevs.tech`) |
| `NOTIFY_WEBHOOK_URL` (+ `NOTIFY_WEBHOOK_TOKEN`) | your WhatsApp gateway, if you have one |

At least one of email or WhatsApp must be set up, or sign-ups can't receive their code (the Trials → Settings page shows what's missing). Without the Turnstile keys the form still works with the hidden bot trap and rate limits, but has no CAPTCHA.

Then fill in **Trials → Settings**: plan names and prices (empty price shows "Contact us") and your payment details.
