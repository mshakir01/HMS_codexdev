import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { config } from './config.js';
import { requireClinicAuth, requireSuperAdminAuth, requireClientHeader, requireModule, notFoundHandler, errorHandler } from './middleware/index.js';
import { resolveSite } from './tenancy/resolve.js';
import { pageMeta } from './services/seo.js';
import authRoutes from './routes/auth.js';
import dashboardRoutes from './routes/dashboard.js';
import appointmentRoutes from './routes/appointments.js';
import scheduleRoutes from './routes/schedule.js';
import patientRoutes from './routes/patients.js';
import catalogRoutes from './routes/catalog.js';
import messageRoutes from './routes/messages.js';
import reportRoutes from './routes/reports.js';
import activityRoutes from './routes/activity.js';
import staffRoutes from './routes/staff.js';
import searchRoutes from './routes/search.js';
import publicRoutes from './routes/public.js';
import settingsRoutes from './routes/settings.js';
import platformRoutes, { domainCheck, platformAuth } from './routes/platform.js';
import assetRoutes from './routes/assets.js';
import opdRoutes from './routes/opd.js';
import emrRoutes from './routes/emr.js';
import labRoutes from './routes/lab.js';
import billingRoutes from './routes/billing.js';
import { stockRouter } from './routes/stock.js';
import ipdRoutes from './routes/ipd.js';
import portalRoutes from './routes/portal.js';
import notificationRoutes from './routes/notifications.js';
import radiologyRoutes from './routes/radiology.js';
import otRoutes from './routes/ot.js';
import accountsRoutes from './routes/accounts.js';
import signupRoutes from './routes/signup.js';
import trialRoutes from './routes/trial.js';
import platformTrialRoutes from './routes/platform-trials.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // behind one reverse proxy (Nginx, Caddy, Render, Railway…)

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          'img-src': ["'self'", 'data:', 'blob:'],
          'frame-src': ['https://www.google.com', 'https://challenges.cloudflare.com'], // Google Maps on clinic websites; Turnstile on trial sign-up
          'script-src': ["'self'", 'https://challenges.cloudflare.com'],
          'style-src': ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          'font-src': ["'self'", 'https://fonts.gstatic.com', 'data:'],
          // Only force https in production; locally the app runs on http://localhost.
          'upgrade-insecure-requests': config.isProd ? [] : null,
        },
      },
      crossOriginResourcePolicy: { policy: 'same-site' },
    }),
  );
  app.use(express.json({ limit: '100kb' }));

  app.get('/api/health', (_req, res) => res.json({ ok: true }));

  // Which clinic does this address (subdomain or own domain) belong to? Sets req.site.
  app.use(resolveSite);

  // Public: clinic images, the clinic website API, and the TLS domain check.
  app.use('/api/assets', assetRoutes);
  app.use('/api/public', cors({ origin: true, allowedHeaders: ['Content-Type', 'X-Api-Key', 'X-Clinic'] }), publicRoutes);
  app.use('/api/domain-check', domainCheck);

  // Dashboard API: only the configured web app origins (and clinic subdomains), with cookies.
  const platformSuffix = `.${config.PLATFORM_DOMAIN}`;
  app.use(
    cors({
      origin: (origin, cb) => {
        if (!origin || config.origins.includes(origin)) return cb(null, true);
        try {
          cb(null, new URL(origin).hostname.endsWith(platformSuffix));
        } catch {
          cb(null, false);
        }
      },
      credentials: true,
      allowedHeaders: ['Content-Type', 'X-HMS-Client', 'X-Clinic'],
    }),
  );
  app.use(cookieParser());

  app.use('/api', requireClientHeader);

  // ---- Super Admin portal: its own sign-in, cookie and routes. Clinic accounts get 403. ----
  app.use('/api/super-admin/auth', platformAuth);
  app.use('/api/super-admin', requireSuperAdminAuth, platformTrialRoutes);
  app.use('/api/super-admin', requireSuperAdminAuth, platformRoutes);

  // ---- Free trial sign-up on the platform website (public). ----
  app.use('/api/signup', signupRoutes);

  // ---- Clinic portal: clinic accounts only, always limited to their own clinic (req.db). ----
  app.use('/api/auth', authRoutes);
  // Patient portal on the clinic website: its own cookie and sign-in by one-time code.
  app.use('/api/portal', portalRoutes);
  app.use('/api', requireClinicAuth);
  app.use('/api/dashboard', dashboardRoutes);
  app.use('/api/appointments', requireModule('appointments'), appointmentRoutes);
  app.use('/api/schedule', requireModule('appointments'), scheduleRoutes);
  app.use('/api/patients', patientRoutes);
  app.use('/api/opd', requireModule('appointments'), opdRoutes);
  app.use('/api/emr', requireModule('emr'), emrRoutes);
  app.use('/api/lab', requireModule('lab'), labRoutes);
  app.use('/api/billing', requireModule('billing'), billingRoutes);
  app.use('/api/pharmacy', requireModule('pharmacy'), stockRouter('pharmacy'));
  app.use('/api/inventory', requireModule('inventory'), stockRouter('general'));
  app.use('/api/ipd', requireModule('ipd'), ipdRoutes);
  app.use('/api/radiology', requireModule('radiology'), radiologyRoutes);
  app.use('/api/ot', requireModule('ot'), otRoutes);
  app.use('/api/accounts', requireModule('accounts'), accountsRoutes);
  app.use('/api/messages', requireModule('inbox'), messageRoutes);
  app.use('/api/notifications', requireModule('notifications'), notificationRoutes);
  app.use('/api/reports', requireModule('reports'), reportRoutes);
  app.use('/api/activity', activityRoutes);
  app.use('/api/staff', staffRoutes);
  app.use('/api/search', searchRoutes);
  app.use('/api/settings', settingsRoutes);
  app.use('/api/trial', trialRoutes);
  app.use('/api', catalogRoutes); // /doctors, /treatments

  app.use('/api', notFoundHandler);

  // Optional single-server deploy: serve the built React app (web/dist). Each clinic's address
  // gets its own <title>, description and favicon so search engines and link previews see them.
  // WEB_DIST, or web/dist next to the server folder (one-folder deploys such as Hostinger Node.js hosting).
  const here = String(import.meta.url || '');
  const dist = process.env.WEB_DIST ? path.resolve(process.env.WEB_DIST) : here.startsWith('file:') ? path.resolve(path.dirname(fileURLToPath(here)), '../../web/dist') : null;
  if (dist && fs.existsSync(path.join(dist, 'index.html'))) {
    const template = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
    app.use(express.static(dist, { maxAge: '1h', index: false }));
    app.get(/^\/(?!api\/).*/, (req, res) => res.type('html').send(pageMeta(template, req.site, req.path)));
  }

  app.use(errorHandler);
  return app;
}
