import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import {
  attachSession,
  type AuthenticatedRequest,
  checkRateLimit,
  clearSessionCookie,
  hashPassword,
  requireAuth,
  sanitizePlainText,
  setSessionCookie,
  signSessionToken,
  validateEmail,
  validateUsername,
  verifyPassword,
} from './auth.js';
import { lookupAndCacheCompound } from './biochem.js';
import { store } from './db.js';
import { CANONICAL_MISSIONS, type SaveGamePayload } from './types.js';
import { cityHub } from './ws.js';

const PORT = Number(process.env.PORT || 3001);
const DIST_DIR = path.resolve(process.cwd(), 'dist');

function getClientIp(req: express.Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) {
    return fwd.split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use(express.json({ limit: '256kb' }));
  app.use(attachSession);

  // 1. Health & Live Server Telemetry
  app.get('/api/health', async (_req, res) => {
    try {
      await store.ping();
      const stats = await store.getStatsSummary();
      res.json({
        ok: true,
        service: 'neon-vice-backend',
        storageMode: store.getStorageMode(),
        onlinePlayers: cityHub.getOnlineCount(),
        uptimeSeconds: Math.round(process.uptime()),
        ...stats,
      });
    } catch (err) {
      res.status(503).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Health check failed',
      });
    }
  });

  // 2. Authentication Routes
  app.get('/api/auth/me', async (req: AuthenticatedRequest, res) => {
    if (!req.sessionUser) {
      res.json({ user: null, saveSummary: null });
      return;
    }
    const user = await store.getUserById(req.sessionUser.uid);
    if (!user) {
      clearSessionCookie(res);
      res.json({ user: null, saveSummary: null });
      return;
    }
    await store.touchLastSeen(user.id);
    const save = await store.getSave(user.id);
    res.json({
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        isGuest: user.isGuest,
        outfitId: user.outfitId,
        createdAt: user.createdAt,
      },
      saveSummary: save
        ? {
            cash: save.cash,
            reputation: save.reputation,
            missionsCompleted: save.missionsCompleted,
            packagesCollected: save.packagesCollected,
            businessesOwned: save.businessesOwned,
            bestCircuitMs: save.bestCircuitMs,
            updatedAt: save.updatedAt,
          }
        : null,
    });
  });

  app.post('/api/auth/register', async (req: AuthenticatedRequest, res) => {
    if (!checkRateLimit(`auth-reg:${getClientIp(req)}`, 15, 60_000)) {
      res.status(429).json({ error: 'Too many requests, please slow down.' });
      return;
    }

    const username = validateUsername(req.body?.username);
    const email = validateEmail(req.body?.email);
    const password =
      typeof req.body?.password === 'string' ? req.body.password : '';

    if (!username) {
      res.status(400).json({
        error: 'Handle must be 3–24 characters (letters, numbers, _ or -).',
      });
      return;
    }
    if (!email) {
      res.status(400).json({ error: 'Please provide a valid email address.' });
      return;
    }
    if (password.length < 6 || password.length > 128) {
      res
        .status(400)
        .json({ error: 'Password must be at least 6 characters long.' });
      return;
    }

    const byName = await store.findUserByUsernameOrEmail(username);
    if (byName && byName.id !== req.sessionUser?.uid) {
      res.status(409).json({ error: 'That operative handle is already taken.' });
      return;
    }
    const byEmail = await store.findUserByUsernameOrEmail(email);
    if (byEmail && byEmail.id !== req.sessionUser?.uid) {
      res.status(409).json({ error: 'That email is already registered.' });
      return;
    }

    const passwordHash = hashPassword(password);
    let user;

    if (req.sessionUser?.isGuest) {
      const existing = await store.getUserById(req.sessionUser.uid);
      if (existing && existing.isGuest) {
        user = await store.upgradeGuestUser(existing.id, {
          username,
          email,
          passwordHash,
        });
      }
    }

    if (!user) {
      user = await store.createUser({
        username,
        email,
        passwordHash,
        isGuest: false,
      });
    }

    const token = signSessionToken({
      uid: user.id,
      username: user.username,
      isGuest: false,
    });
    setSessionCookie(req, res, token);
    cityHub.syncSessionUsername(user.id, user.username);

    const ev = await store.addCityEvent(
      'arrival',
      user.username,
      `${user.username} joined the Neon Vice Syndicate.`,
      'Ocean Drive Beachfront',
    );
    cityHub.broadcastCityEvent(ev);

    res.status(201).json({
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        isGuest: user.isGuest,
        outfitId: user.outfitId,
      },
    });
  });

  app.post('/api/auth/login', async (req, res) => {
    if (!checkRateLimit(`auth-login:${getClientIp(req)}`, 20, 60_000)) {
      res.status(429).json({ error: 'Too many login attempts.' });
      return;
    }

    const identifier =
      typeof req.body?.identifier === 'string' ? req.body.identifier.trim() : '';
    const password =
      typeof req.body?.password === 'string' ? req.body.password : '';

    if (!identifier || !password) {
      res.status(400).json({ error: 'Handle/email and password required.' });
      return;
    }

    const user = await store.findUserByUsernameOrEmail(identifier);
    if (!user || !user.passwordHash || !verifyPassword(password, user.passwordHash)) {
      res.status(401).json({ error: 'Invalid credentials.' });
      return;
    }

    await store.touchLastSeen(user.id);
    const token = signSessionToken({
      uid: user.id,
      username: user.username,
      isGuest: user.isGuest,
    });
    setSessionCookie(req, res, token);

    res.json({
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        isGuest: user.isGuest,
        outfitId: user.outfitId,
      },
    });
  });

  app.post('/api/auth/guest', async (req: AuthenticatedRequest, res) => {
    if (!checkRateLimit(`auth-guest:${getClientIp(req)}`, 15, 60_000)) {
      res.status(429).json({ error: 'Rate limit reached.' });
      return;
    }

    if (req.sessionUser) {
      const existing = await store.getUserById(req.sessionUser.uid);
      if (existing) {
        res.json({
          user: {
            id: existing.id,
            username: existing.username,
            email: existing.email,
            isGuest: existing.isGuest,
            outfitId: existing.outfitId,
          },
        });
        return;
      }
    }

    const handleSuffix = crypto.randomBytes(2).toString('hex').toUpperCase();
    const username = `Vice_${handleSuffix}`;
    const user = await store.createUser({
      username,
      email: null,
      passwordHash: null,
      isGuest: true,
    });

    const token = signSessionToken({
      uid: user.id,
      username: user.username,
      isGuest: true,
    });
    setSessionCookie(req, res, token);

    res.status(201).json({
      user: {
        id: user.id,
        username: user.username,
        email: null,
        isGuest: true,
        outfitId: user.outfitId,
      },
    });
  });

  app.post('/api/auth/logout', (_req, res) => {
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  // 3. Cloud Save Endpoints
  app.get('/api/saves/current', requireAuth, async (req: AuthenticatedRequest, res) => {
    const save = await store.getSave(req.sessionUser!.uid);
    res.json({ save });
  });

  app.put('/api/saves/current', requireAuth, async (req: AuthenticatedRequest, res) => {
    const payload = req.body?.save as SaveGamePayload | undefined;
    if (!payload || typeof payload !== 'object') {
      res.status(400).json({ error: 'Missing save payload' });
      return;
    }

    const prev = await store.getSave(req.sessionUser!.uid);
    const saved = await store.upsertSave(req.sessionUser!.uid, payload);

    // Announce newly acquired empire properties in live dispatch
    const prevBiz = new Set(prev?.saveJson?.ownedBusinessIds ?? []);
    const newBiz = (payload.ownedBusinessIds ?? []).filter((b) => !prevBiz.has(b));
    if (newBiz.length > 0) {
      const ev = await store.addCityEvent(
        'property',
        req.sessionUser!.username,
        `${req.sessionUser!.username} acquired ${newBiz.length} Syndicate property asset(s)!`,
        'Vice Downtown',
      );
      cityHub.broadcastCityEvent(ev);
    }

    res.json({ save: saved });
  });

  app.delete('/api/saves/current', requireAuth, async (req: AuthenticatedRequest, res) => {
    await store.deleteSave(req.sessionUser!.uid);
    res.json({ ok: true });
  });

  // 4. Mission Telemetry & Global Leaderboard
  app.post('/api/missions/complete', requireAuth, async (req: AuthenticatedRequest, res) => {
    const missionId =
      typeof req.body?.missionId === 'string' ? req.body.missionId : '';
    const mission = CANONICAL_MISSIONS[missionId];
    if (!mission) {
      res.status(400).json({ error: 'Unknown mission ID' });
      return;
    }

    const durationMs =
      typeof req.body?.durationMs === 'number' &&
      Number.isFinite(req.body.durationMs) &&
      req.body.durationMs > 0
        ? Math.round(req.body.durationMs)
        : null;

    await store.recordMissionRun({
      userId: req.sessionUser!.uid,
      missionId: mission.id,
      missionTitle: mission.title,
      durationMs,
      rewardCash: mission.rewardCash,
      rewardRep: mission.rewardReputation,
    });

    const timeNote = durationMs ? ` (${(durationMs / 1000).toFixed(1)}s)` : '';
    const ev = await store.addCityEvent(
      'mission',
      req.sessionUser!.username,
      `Cleared ${mission.title}${timeNote} · +$${mission.rewardCash.toLocaleString()}`,
      'Neon Vice',
    );
    cityHub.broadcastCityEvent(ev);

    res.json({ ok: true, mission });
  });

  app.get('/api/leaderboard', async (req, res) => {
    const sortParam = String(req.query.sort || 'reputation');
    const sortBy =
      sortParam === 'cash' ||
      sortParam === 'missions' ||
      sortParam === 'circuit'
        ? sortParam
        : 'reputation';
    const entries = await store.getLeaderboard(
      sortBy,
      cityHub.getOnlineUserIds(),
      25,
    );
    res.json({ sortBy, entries, onlineCount: cityHub.getOnlineCount() });
  });

  // 5. Bio-Chem Forensic Lab (Server-Cached PubChem Proxy + Archive)
  app.get('/api/biochem/lookup', async (req: AuthenticatedRequest, res) => {
    const rawName = typeof req.query.name === 'string' ? req.query.name : '';
    const cleanName = sanitizePlainText(rawName, 80);
    if (!cleanName) {
      res.status(400).json({ error: 'Compound name is required' });
      return;
    }

    try {
      const actor = req.sessionUser?.username ?? 'Port Vice Lab';
      const result = await lookupAndCacheCompound(cleanName, actor);
      if (!result.fromCache) {
        const ev = await store.addCityEvent(
          'biochem',
          actor,
          `Verified ${result.profile.queryName} (CID ${result.profile.cid}, ${result.profile.molecularFormula}) via PubChem`,
          'Port Vice Harbor',
        );
        cityHub.broadcastCityEvent(ev);
      }
      res.json(result);
    } catch (err) {
      res.status(404).json({
        error: err instanceof Error ? err.message : 'PubChem lookup failed',
      });
    }
  });

  app.get('/api/biochem/archive', async (_req, res) => {
    const compounds = await store.getCompoundArchive(18);
    res.json({ compounds });
  });

  // 6. Live Dispatch & Syndicate Radio Chat
  app.get('/api/dispatch', async (_req, res) => {
    const events = await store.getRecentCityEvents(30);
    res.json({
      events,
      onlineCount: cityHub.getOnlineCount(),
      onlinePlayers: cityHub.getOnlinePlayers(),
    });
  });

  app.post('/api/dispatch/chat', async (req: AuthenticatedRequest, res) => {
    const ip = getClientIp(req);
    if (!checkRateLimit(`chat:${ip}`, 8, 15_000)) {
      res.status(429).json({ error: 'Slow down on the radio channel.' });
      return;
    }
    const text = sanitizePlainText(req.body?.message, 180);
    if (!text) {
      res.status(400).json({ error: 'Message cannot be empty' });
      return;
    }
    const actor =
      req.sessionUser?.username ||
      sanitizePlainText(req.body?.handle, 24) ||
      'Anonymous_Operative';
    const district = sanitizePlainText(req.body?.district, 48) || 'Portal Lobby';

    const event = await store.addCityEvent('chat', actor, text, district);
    cityHub.broadcastCityEvent(event);
    res.status(201).json({ event });
  });

  app.post('/api/dispatch/alert', requireAuth, async (req: AuthenticatedRequest, res) => {
    if (!checkRateLimit(`alert:${req.sessionUser!.uid}`, 4, 15_000)) {
      res.json({ ok: true });
      return;
    }
    const stars = Math.max(1, Math.min(5, Number(req.body?.wantedLevel || 0)));
    const district = sanitizePlainText(req.body?.district, 48) || 'Neon Vice';
    if (stars >= 3) {
      const event = await store.addCityEvent(
        'wanted',
        req.sessionUser!.username,
        `★${stars} VCPD pursuit active in ${district}!`,
        district,
      );
      cityHub.broadcastCityEvent(event);
    }
    res.json({ ok: true });
  });

  // 7. Static Frontend & SPA Fallback
  if (fs.existsSync(DIST_DIR)) {
    app.use(
      express.static(DIST_DIR, {
        maxAge: '1h',
        index: false,
      }),
    );

    app.get(/^\/(?!api\/|ws$).*/, (_req, res) => {
      res.sendFile('index.html', { root: DIST_DIR });
    });
  } else {
    app.get('/', (_req, res) => {
      res.status(200).json({
        message: 'Neon Vice API server running (run npm run build for frontend assets)',
      });
    });
  }

  return app;
}

async function main() {
  await store.init();
  const app = createApp();
  const server = http.createServer(app);
  cityHub.attach(server);

  server.listen(PORT, '0.0.0.0', () => {
    console.log(
      `[Neon Vice] Server listening on http://0.0.0.0:${PORT} (storage: ${store.getStorageMode()})`,
    );
  });

  // Warm PubChem archive in background if empty
  void (async () => {
    try {
      const existing = await store.getCompoundArchive(1);
      if (existing.length === 0) {
        for (const name of ['Lidocaine', 'Dopamine', 'Caffeine']) {
          await lookupAndCacheCompound(name, 'Dr. Elena Rostova').catch(() => {});
        }
      }
    } catch {
      // Non-fatal startup warmup
    }
  })();
}

if (process.env.NEON_VICE_TEST_NO_LISTEN !== '1') {
  main().catch((err) => {
    console.error('[Neon Vice] Fatal startup error:', err);
    process.exit(1);
  });
}
