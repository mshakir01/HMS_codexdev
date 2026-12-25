import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  MONGODB_URI: z.string().min(1, 'MONGODB_URI is required'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  CLIENT_ORIGIN: z.string().default('http://localhost:5173'),
  CLINIC_NAME: z.string().default('HMS'),
  PUBLIC_API_KEY: z.string().optional().default(''),
  SEED_ADMIN_EMAIL: z.string().email().optional(),
  SEED_ADMIN_PASSWORD: z.string().min(10).optional(),
  // Multi-clinic
  PLATFORM_DOMAIN: z.string().default('localhost'), // clinics live at <slug>.PLATFORM_DOMAIN
  ALLOW_CLINIC_OVERRIDE: z.enum(['true', 'false']).optional(), // ?clinic=<slug> picks a clinic (dev/demo only)
  SUPER_ADMIN_EMAIL: z.string().email().optional(),
  SUPER_ADMIN_PASSWORD: z.string().min(12, 'SUPER_ADMIN_PASSWORD must be at least 12 characters').optional(),
  // WhatsApp / SMS: messages are POSTed as JSON to this gateway (your WhatsApp Business or SMS provider's webhook).
  NOTIFY_WEBHOOK_URL: z.string().url().optional(),
  NOTIFY_WEBHOOK_TOKEN: z.string().optional(),
  // Email (trial codes and reminders) through an SMTP mailbox, e.g. Hostinger: smtp.hostinger.com, 465.
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(465),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  MAIL_FROM: z.string().optional(), // e.g. "HMS <no-reply@codexdevs.tech>"; defaults to SMTP_USER
  // Cloudflare Turnstile on the trial sign-up form.
  TURNSTILE_SITE_KEY: z.string().optional(),
  TURNSTILE_SECRET_KEY: z.string().optional(),
});

// Blank lines in .env (e.g. `ALLOW_CLINIC_OVERRIDE=`) mean "not set", not an empty value.
const env = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== ''));
const parsed = schema.safeParse(env);
if (!parsed.success) {
  const msg = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
  console.error(`Invalid environment configuration:\n${msg}\nSee .env.example`);
  process.exit(1);
}

export const config = {
  ...parsed.data,
  isProd: parsed.data.NODE_ENV === 'production',
  ALLOW_CLINIC_OVERRIDE: parsed.data.ALLOW_CLINIC_OVERRIDE ? parsed.data.ALLOW_CLINIC_OVERRIDE === 'true' : parsed.data.NODE_ENV !== 'production',
  PLATFORM_DOMAIN: parsed.data.PLATFORM_DOMAIN.toLowerCase(),
  origins: parsed.data.CLIENT_ORIGIN.split(',').map((s) => s.trim()).filter(Boolean),
  sessionCookie: 'hms_session',
  sessionHours: 10,
};
