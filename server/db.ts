import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Pool } from 'pg';
import type {
  BioChemCompoundRecord,
  CityEventRecord,
  CityEventType,
  LeaderboardEntry,
  PlayerSaveRecord,
  SaveGamePayload,
  UserRecord,
} from './types.js';

export type StorageMode = 'postgres' | 'local-fallback';

interface LocalStoreFile {
  users: UserRecord[];
  saves: PlayerSaveRecord[];
  missionRuns: {
    id: string;
    userId: string;
    missionId: string;
    missionTitle: string;
    durationMs: number | null;
    rewardCash: number;
    rewardRep: number;
    completedAt: string;
  }[];
  compounds: BioChemCompoundRecord[];
  events: CityEventRecord[];
}

const LOCAL_DB_PATH = path.resolve(process.cwd(), '.local-dev-db.json');

export class NeonViceStore {
  private pool: Pool | null = null;
  private mode: StorageMode = 'local-fallback';
  private localData: LocalStoreFile = {
    users: [],
    saves: [],
    missionRuns: [],
    compounds: [],
    events: [],
  };

  public getStorageMode(): StorageMode {
    return this.mode;
  }

  public async init(): Promise<void> {
    const dbUrl = process.env.DATABASE_URL?.trim();
    if (dbUrl) {
      const isLocal =
        dbUrl.includes('localhost') || dbUrl.includes('127.0.0.1');
      const preferNoSsl = process.env.PGSSLMODE === 'disable' || isLocal;
      this.pool = new Pool({
        connectionString: dbUrl,
        max: 10,
        idleTimeoutMillis: 30_000,
        ssl: preferNoSsl ? false : { rejectUnauthorized: false },
      });

      try {
        await this.pool.query('SELECT 1');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (
          !preferNoSsl &&
          (msg.includes('does not support SSL') ||
            msg.includes('SSL') ||
            msg.includes('ECONNRESET'))
        ) {
          await this.pool.end().catch(() => {});
          this.pool = new Pool({
            connectionString: dbUrl,
            max: 10,
            idleTimeoutMillis: 30_000,
            ssl: false,
          });
          await this.pool.query('SELECT 1');
        } else {
          throw err;
        }
      }

      await this.runPostgresMigrations();
      this.mode = 'postgres';
      await this.ensureInitialCityEvents();
      return;
    }

    this.mode = 'local-fallback';
    this.loadLocalStore();
    await this.ensureInitialCityEvents();
  }

  private async runPostgresMigrations(): Promise<void> {
    if (!this.pool) return;
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT UNIQUE NOT NULL,
        email TEXT UNIQUE,
        password_hash TEXT,
        is_guest BOOLEAN NOT NULL DEFAULT false,
        outfit_id TEXT NOT NULL DEFAULT 'miami_pastel',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS player_saves (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        save_json JSONB NOT NULL,
        cash INTEGER NOT NULL DEFAULT 1000,
        reputation INTEGER NOT NULL DEFAULT 50,
        missions_completed INTEGER NOT NULL DEFAULT 0,
        packages_collected INTEGER NOT NULL DEFAULT 0,
        businesses_owned INTEGER NOT NULL DEFAULT 0,
        best_circuit_ms INTEGER,
        playtime_seconds INTEGER NOT NULL DEFAULT 0,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS mission_runs (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        mission_id TEXT NOT NULL,
        mission_title TEXT NOT NULL,
        duration_ms INTEGER,
        reward_cash INTEGER NOT NULL,
        reward_rep INTEGER NOT NULL,
        completed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS biochem_compounds (
        cid INTEGER PRIMARY KEY,
        query_name TEXT NOT NULL,
        normalized_name TEXT UNIQUE NOT NULL,
        molecular_formula TEXT NOT NULL,
        molecular_weight DOUBLE PRECISION NOT NULL,
        canonical_smiles TEXT NOT NULL,
        inchi_key TEXT NOT NULL,
        x_log_p DOUBLE PRECISION NOT NULL,
        tpsa DOUBLE PRECISION NOT NULL,
        h_bond_donor_count INTEGER NOT NULL,
        h_bond_acceptor_count INTEGER NOT NULL,
        rotatable_bond_count INTEGER NOT NULL,
        complexity DOUBLE PRECISION NOT NULL,
        image_2d_url TEXT NOT NULL,
        pubchem_record_url TEXT NOT NULL,
        lipinski_violations INTEGER NOT NULL,
        lipinski_pass BOOLEAN NOT NULL,
        veber_pass BOOLEAN NOT NULL,
        bbb_permeable BOOLEAN NOT NULL,
        discovered_by TEXT,
        lookup_count INTEGER NOT NULL DEFAULT 1,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS city_events (
        id TEXT PRIMARY KEY,
        event_type TEXT NOT NULL,
        actor_name TEXT NOT NULL,
        message TEXT NOT NULL,
        district TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_player_saves_rep
        ON player_saves (reputation DESC, cash DESC);
      CREATE INDEX IF NOT EXISTS idx_city_events_created
        ON city_events (created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_biochem_updated
        ON biochem_compounds (updated_at DESC);
    `);
  }

  private loadLocalStore(): void {
    try {
      if (fs.existsSync(LOCAL_DB_PATH)) {
        const raw = fs.readFileSync(LOCAL_DB_PATH, 'utf8');
        const parsed = JSON.parse(raw) as Partial<LocalStoreFile>;
        this.localData = {
          users: parsed.users ?? [],
          saves: parsed.saves ?? [],
          missionRuns: parsed.missionRuns ?? [],
          compounds: parsed.compounds ?? [],
          events: parsed.events ?? [],
        };
      }
    } catch {
      // Keep clean empty local store if corrupted
    }
  }

  private persistLocalStore(): void {
    if (this.mode !== 'local-fallback') return;
    try {
      fs.writeFileSync(
        LOCAL_DB_PATH,
        JSON.stringify(this.localData, null, 2),
        'utf8',
      );
    } catch {
      // Ignore write failures in read-only edge envs
    }
  }

  private async ensureInitialCityEvents(): Promise<void> {
    const existing = await this.getRecentCityEvents(1);
    if (existing.length > 0) return;

    await this.addCityEvent(
      'arrival',
      'VCPD Dispatch',
      'Neon Vice City network online. Ocean Drive patrol units active.',
      'Ocean Drive Beachfront',
    );
    await this.addCityEvent(
      'biochem',
      'Dr. Elena Rostova',
      'Port Vice Bio-Chem Lab synced with live NCBI PubChem molecular uplink.',
      'Port Vice Harbor',
    );
  }

  public async ping(): Promise<boolean> {
    if (this.mode === 'postgres' && this.pool) {
      await this.pool.query('SELECT 1');
      return true;
    }
    return true;
  }

  public async getStatsSummary(): Promise<{
    totalUsers: number;
    totalMissionsCompleted: number;
    totalCompoundsCached: number;
  }> {
    if (this.mode === 'postgres' && this.pool) {
      const [u, m, c] = await Promise.all([
        this.pool.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM users'),
        this.pool.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM mission_runs'),
        this.pool.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM biochem_compounds'),
      ]);
      return {
        totalUsers: Number(u.rows[0]?.count ?? 0),
        totalMissionsCompleted: Number(m.rows[0]?.count ?? 0),
        totalCompoundsCached: Number(c.rows[0]?.count ?? 0),
      };
    }

    return {
      totalUsers: this.localData.users.length,
      totalMissionsCompleted: this.localData.missionRuns.length,
      totalCompoundsCached: this.localData.compounds.length,
    };
  }

  public async findUserByUsernameOrEmail(
    identifier: string,
  ): Promise<UserRecord | null> {
    const norm = identifier.trim().toLowerCase();
    if (this.mode === 'postgres' && this.pool) {
      const res = await this.pool.query<{
        id: string;
        username: string;
        email: string | null;
        password_hash: string | null;
        is_guest: boolean;
        outfit_id: string;
        created_at: Date;
        last_seen_at: Date;
      }>(
        `SELECT id, username, email, password_hash, is_guest, outfit_id, created_at, last_seen_at
         FROM users
         WHERE LOWER(username) = $1 OR LOWER(email) = $1
         LIMIT 1`,
        [norm],
      );
      const row = res.rows[0];
      return row ? this.mapPgUser(row) : null;
    }

    return (
      this.localData.users.find(
        (u) =>
          u.username.toLowerCase() === norm ||
          (u.email && u.email.toLowerCase() === norm),
      ) ?? null
    );
  }

  public async getUserById(id: string): Promise<UserRecord | null> {
    if (this.mode === 'postgres' && this.pool) {
      const res = await this.pool.query<{
        id: string;
        username: string;
        email: string | null;
        password_hash: string | null;
        is_guest: boolean;
        outfit_id: string;
        created_at: Date;
        last_seen_at: Date;
      }>(
        `SELECT id, username, email, password_hash, is_guest, outfit_id, created_at, last_seen_at
         FROM users WHERE id = $1 LIMIT 1`,
        [id],
      );
      const row = res.rows[0];
      return row ? this.mapPgUser(row) : null;
    }

    return this.localData.users.find((u) => u.id === id) ?? null;
  }

  public async createUser(input: {
    username: string;
    email: string | null;
    passwordHash: string | null;
    isGuest: boolean;
  }): Promise<UserRecord> {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    if (this.mode === 'postgres' && this.pool) {
      const res = await this.pool.query<{
        id: string;
        username: string;
        email: string | null;
        password_hash: string | null;
        is_guest: boolean;
        outfit_id: string;
        created_at: Date;
        last_seen_at: Date;
      }>(
        `INSERT INTO users (id, username, email, password_hash, is_guest)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, username, email, password_hash, is_guest, outfit_id, created_at, last_seen_at`,
        [id, input.username, input.email, input.passwordHash, input.isGuest],
      );
      return this.mapPgUser(res.rows[0]);
    }

    const rec: UserRecord = {
      id,
      username: input.username,
      email: input.email,
      passwordHash: input.passwordHash,
      isGuest: input.isGuest,
      outfitId: 'miami_pastel',
      createdAt: now,
      lastSeenAt: now,
    };
    this.localData.users.push(rec);
    this.persistLocalStore();
    return rec;
  }

  public async upgradeGuestUser(
    userId: string,
    input: { username: string; email: string; passwordHash: string },
  ): Promise<UserRecord | null> {
    if (this.mode === 'postgres' && this.pool) {
      const res = await this.pool.query<{
        id: string;
        username: string;
        email: string | null;
        password_hash: string | null;
        is_guest: boolean;
        outfit_id: string;
        created_at: Date;
        last_seen_at: Date;
      }>(
        `UPDATE users
         SET username = $2, email = $3, password_hash = $4, is_guest = false, last_seen_at = NOW()
         WHERE id = $1
         RETURNING id, username, email, password_hash, is_guest, outfit_id, created_at, last_seen_at`,
        [userId, input.username, input.email, input.passwordHash],
      );
      return res.rows[0] ? this.mapPgUser(res.rows[0]) : null;
    }

    const user = this.localData.users.find((u) => u.id === userId);
    if (!user) return null;
    user.username = input.username;
    user.email = input.email;
    user.passwordHash = input.passwordHash;
    user.isGuest = false;
    user.lastSeenAt = new Date().toISOString();
    this.persistLocalStore();
    return user;
  }

  public async touchLastSeen(userId: string): Promise<void> {
    if (this.mode === 'postgres' && this.pool) {
      await this.pool.query(
        'UPDATE users SET last_seen_at = NOW() WHERE id = $1',
        [userId],
      );
      return;
    }
    const user = this.localData.users.find((u) => u.id === userId);
    if (user) {
      user.lastSeenAt = new Date().toISOString();
      this.persistLocalStore();
    }
  }

  public async getSave(userId: string): Promise<PlayerSaveRecord | null> {
    if (this.mode === 'postgres' && this.pool) {
      const res = await this.pool.query<{
        user_id: string;
        save_json: SaveGamePayload;
        cash: number;
        reputation: number;
        missions_completed: number;
        packages_collected: number;
        businesses_owned: number;
        best_circuit_ms: number | null;
        playtime_seconds: number;
        updated_at: Date;
      }>('SELECT * FROM player_saves WHERE user_id = $1 LIMIT 1', [userId]);
      const r = res.rows[0];
      if (!r) return null;
      return {
        userId: r.user_id,
        saveJson: r.save_json,
        cash: r.cash,
        reputation: r.reputation,
        missionsCompleted: r.missions_completed,
        packagesCollected: r.packages_collected,
        businessesOwned: r.businesses_owned,
        bestCircuitMs: r.best_circuit_ms,
        playtimeSeconds: r.playtime_seconds,
        updatedAt: r.updated_at.toISOString(),
      };
    }

    return this.localData.saves.find((s) => s.userId === userId) ?? null;
  }

  public async upsertSave(
    userId: string,
    payload: SaveGamePayload,
  ): Promise<PlayerSaveRecord> {
    const cash = Math.max(0, Math.min(999_999_999, Math.round(payload.cash ?? 0)));
    const reputation = Math.max(
      0,
      Math.min(999_999_999, Math.round(payload.reputation ?? 0)),
    );
    const missionsCompleted = Array.isArray(payload.completedMissionIds)
      ? payload.completedMissionIds.length
      : 0;
    const packagesCollected = Array.isArray(payload.collectedPackageIds)
      ? payload.collectedPackageIds.length
      : 0;
    const businessesOwned = Array.isArray(payload.ownedBusinessIds)
      ? payload.ownedBusinessIds.length
      : 0;
    const outfitId =
      typeof payload.activeOutfitId === 'string'
        ? payload.activeOutfitId
        : 'miami_pastel';
    const incomingCircuit =
      typeof payload.bestCircuitMs === 'number' && payload.bestCircuitMs > 0
        ? Math.round(payload.bestCircuitMs)
        : null;
    const playtimeSeconds = Math.max(
      0,
      Math.round(payload.playtimeSeconds ?? 0),
    );
    const now = new Date().toISOString();

    if (this.mode === 'postgres' && this.pool) {
      await this.pool.query(
        'UPDATE users SET outfit_id = $2, last_seen_at = NOW() WHERE id = $1',
        [userId, outfitId],
      );
      const res = await this.pool.query<{
        user_id: string;
        save_json: SaveGamePayload;
        cash: number;
        reputation: number;
        missions_completed: number;
        packages_collected: number;
        businesses_owned: number;
        best_circuit_ms: number | null;
        playtime_seconds: number;
        updated_at: Date;
      }>(
        `INSERT INTO player_saves (
           user_id, save_json, cash, reputation, missions_completed,
           packages_collected, businesses_owned, best_circuit_ms, playtime_seconds, updated_at
         ) VALUES ($1, $2::jsonb, $3, $4, $5, $6, $7, $8, $9, NOW())
         ON CONFLICT (user_id) DO UPDATE SET
           save_json = EXCLUDED.save_json,
           cash = EXCLUDED.cash,
           reputation = EXCLUDED.reputation,
           missions_completed = EXCLUDED.missions_completed,
           packages_collected = EXCLUDED.packages_collected,
           businesses_owned = EXCLUDED.businesses_owned,
           best_circuit_ms = CASE
             WHEN player_saves.best_circuit_ms IS NULL THEN EXCLUDED.best_circuit_ms
             WHEN EXCLUDED.best_circuit_ms IS NULL THEN player_saves.best_circuit_ms
             ELSE LEAST(player_saves.best_circuit_ms, EXCLUDED.best_circuit_ms)
           END,
           playtime_seconds = GREATEST(player_saves.playtime_seconds, EXCLUDED.playtime_seconds),
           updated_at = NOW()
         RETURNING *`,
        [
          userId,
          JSON.stringify(payload),
          cash,
          reputation,
          missionsCompleted,
          packagesCollected,
          businessesOwned,
          incomingCircuit,
          playtimeSeconds,
        ],
      );
      const r = res.rows[0];
      return {
        userId: r.user_id,
        saveJson: r.save_json,
        cash: r.cash,
        reputation: r.reputation,
        missionsCompleted: r.missions_completed,
        packagesCollected: r.packages_collected,
        businessesOwned: r.businesses_owned,
        bestCircuitMs: r.best_circuit_ms,
        playtimeSeconds: r.playtime_seconds,
        updatedAt: r.updated_at.toISOString(),
      };
    }

    const user = this.localData.users.find((u) => u.id === userId);
    if (user) {
      user.outfitId = outfitId;
      user.lastSeenAt = now;
    }

    const idx = this.localData.saves.findIndex((s) => s.userId === userId);
    const prev = idx >= 0 ? this.localData.saves[idx] : null;
    const bestCircuitMs =
      prev?.bestCircuitMs && incomingCircuit
        ? Math.min(prev.bestCircuitMs, incomingCircuit)
        : (incomingCircuit ?? prev?.bestCircuitMs ?? null);

    const record: PlayerSaveRecord = {
      userId,
      saveJson: payload,
      cash,
      reputation,
      missionsCompleted,
      packagesCollected,
      businessesOwned,
      bestCircuitMs,
      playtimeSeconds: Math.max(prev?.playtimeSeconds ?? 0, playtimeSeconds),
      updatedAt: now,
    };

    if (idx >= 0) {
      this.localData.saves[idx] = record;
    } else {
      this.localData.saves.push(record);
    }
    this.persistLocalStore();
    return record;
  }

  public async deleteSave(userId: string): Promise<void> {
    if (this.mode === 'postgres' && this.pool) {
      await this.pool.query('DELETE FROM player_saves WHERE user_id = $1', [
        userId,
      ]);
      return;
    }
    this.localData.saves = this.localData.saves.filter(
      (s) => s.userId !== userId,
    );
    this.persistLocalStore();
  }

  public async recordMissionRun(input: {
    userId: string;
    missionId: string;
    missionTitle: string;
    durationMs: number | null;
    rewardCash: number;
    rewardRep: number;
  }): Promise<void> {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    if (this.mode === 'postgres' && this.pool) {
      await this.pool.query(
        `INSERT INTO mission_runs (id, user_id, mission_id, mission_title, duration_ms, reward_cash, reward_rep)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          id,
          input.userId,
          input.missionId,
          input.missionTitle,
          input.durationMs,
          input.rewardCash,
          input.rewardRep,
        ],
      );
      if (input.missionId === 'm3_street_heat' && input.durationMs) {
        await this.pool.query(
          `UPDATE player_saves
           SET best_circuit_ms = CASE
             WHEN best_circuit_ms IS NULL THEN $2
             ELSE LEAST(best_circuit_ms, $2)
           END
           WHERE user_id = $1`,
          [input.userId, input.durationMs],
        );
      }
      return;
    }

    this.localData.missionRuns.push({ id, ...input, completedAt: now });
    if (input.missionId === 'm3_street_heat' && input.durationMs) {
      const save = this.localData.saves.find((s) => s.userId === input.userId);
      if (save) {
        save.bestCircuitMs = save.bestCircuitMs
          ? Math.min(save.bestCircuitMs, input.durationMs)
          : input.durationMs;
      }
    }
    this.persistLocalStore();
  }

  public async getLeaderboard(
    sortBy: 'reputation' | 'cash' | 'missions' | 'circuit',
    onlineUserIds: Set<string>,
    limit = 25,
  ): Promise<LeaderboardEntry[]> {
    if (this.mode === 'postgres' && this.pool) {
      const orderSql =
        sortBy === 'cash'
          ? 's.cash DESC, s.reputation DESC'
          : sortBy === 'missions'
            ? 's.missions_completed DESC, s.reputation DESC'
            : sortBy === 'circuit'
              ? 's.best_circuit_ms ASC NULLS LAST, s.reputation DESC'
              : 's.reputation DESC, s.cash DESC';

      const res = await this.pool.query<{
        user_id: string;
        username: string;
        is_guest: boolean;
        outfit_id: string;
        cash: number;
        reputation: number;
        missions_completed: number;
        packages_collected: number;
        businesses_owned: number;
        best_circuit_ms: number | null;
        playtime_seconds: number;
        updated_at: Date;
      }>(
        `SELECT s.user_id, u.username, u.is_guest, u.outfit_id,
                s.cash, s.reputation, s.missions_completed, s.packages_collected,
                s.businesses_owned, s.best_circuit_ms, s.playtime_seconds, s.updated_at
         FROM player_saves s
         JOIN users u ON u.id = s.user_id
         ORDER BY ${orderSql}
         LIMIT $1`,
        [limit],
      );

      return res.rows.map((r, i) => ({
        rank: i + 1,
        userId: r.user_id,
        username: r.username,
        isGuest: r.is_guest,
        outfitId: r.outfit_id,
        cash: r.cash,
        reputation: r.reputation,
        missionsCompleted: r.missions_completed,
        packagesCollected: r.packages_collected,
        businessesOwned: r.businesses_owned,
        bestCircuitMs: r.best_circuit_ms,
        playtimeSeconds: r.playtime_seconds,
        updatedAt: r.updated_at.toISOString(),
        isOnline: onlineUserIds.has(r.user_id),
      }));
    }

    const joined: LeaderboardEntry[] = [];
    for (const s of this.localData.saves) {
      const u = this.localData.users.find((usr) => usr.id === s.userId);
      if (!u) continue;
      joined.push({
        rank: 0,
        userId: u.id,
        username: u.username,
        isGuest: u.isGuest,
        outfitId: u.outfitId,
        cash: s.cash,
        reputation: s.reputation,
        missionsCompleted: s.missionsCompleted,
        packagesCollected: s.packagesCollected,
        businessesOwned: s.businessesOwned,
        bestCircuitMs: s.bestCircuitMs,
        playtimeSeconds: s.playtimeSeconds,
        updatedAt: s.updatedAt,
        isOnline: onlineUserIds.has(u.id),
      });
    }

    joined.sort((a, b) => {
      if (sortBy === 'cash') return b.cash - a.cash || b.reputation - a.reputation;
      if (sortBy === 'missions')
        return b.missionsCompleted - a.missionsCompleted || b.reputation - a.reputation;
      if (sortBy === 'circuit') {
        const ac = a.bestCircuitMs ?? Number.MAX_SAFE_INTEGER;
        const bc = b.bestCircuitMs ?? Number.MAX_SAFE_INTEGER;
        return ac - bc || b.reputation - a.reputation;
      }
      return b.reputation - a.reputation || b.cash - a.cash;
    });

    return joined.slice(0, limit).map((e, i) => ({ ...e, rank: i + 1 }));
  }

  public async getCachedCompound(
    normalizedName: string,
  ): Promise<BioChemCompoundRecord | null> {
    if (this.mode === 'postgres' && this.pool) {
      const res = await this.pool.query(
        `UPDATE biochem_compounds
         SET lookup_count = lookup_count + 1
         WHERE normalized_name = $1
         RETURNING *`,
        [normalizedName],
      );
      return res.rows[0] ? this.mapPgCompound(res.rows[0]) : null;
    }

    const match = this.localData.compounds.find(
      (c) => c.normalizedName === normalizedName,
    );
    if (match) {
      match.lookupCount++;
      this.persistLocalStore();
    }
    return match ?? null;
  }

  public async upsertCompound(
    rec: Omit<BioChemCompoundRecord, 'lookupCount' | 'updatedAt'>,
  ): Promise<BioChemCompoundRecord> {
    const now = new Date().toISOString();

    if (this.mode === 'postgres' && this.pool) {
      const res = await this.pool.query(
        `INSERT INTO biochem_compounds (
           cid, query_name, normalized_name, molecular_formula, molecular_weight,
           canonical_smiles, inchi_key, x_log_p, tpsa, h_bond_donor_count,
           h_bond_acceptor_count, rotatable_bond_count, complexity, image_2d_url,
           pubchem_record_url, lipinski_violations, lipinski_pass, veber_pass,
           bbb_permeable, discovered_by, lookup_count, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
           $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, 1, NOW()
         )
         ON CONFLICT (cid) DO UPDATE SET
           query_name = EXCLUDED.query_name,
           normalized_name = EXCLUDED.normalized_name,
           lookup_count = biochem_compounds.lookup_count + 1,
           updated_at = NOW()
         RETURNING *`,
        [
          rec.cid,
          rec.queryName,
          rec.normalizedName,
          rec.molecularFormula,
          rec.molecularWeight,
          rec.canonicalSmiles,
          rec.inchiKey,
          rec.xLogP,
          rec.tpsa,
          rec.hBondDonorCount,
          rec.hBondAcceptorCount,
          rec.rotatableBondCount,
          rec.complexity,
          rec.image2dUrl,
          rec.pubchemRecordUrl,
          rec.lipinskiViolations,
          rec.lipinskiPass,
          rec.veberPass,
          rec.bbbPermeable,
          rec.discoveredBy,
        ],
      );
      return this.mapPgCompound(res.rows[0]);
    }

    const idx = this.localData.compounds.findIndex((c) => c.cid === rec.cid);
    const full: BioChemCompoundRecord = {
      ...rec,
      lookupCount: idx >= 0 ? this.localData.compounds[idx].lookupCount + 1 : 1,
      updatedAt: now,
    };
    if (idx >= 0) {
      this.localData.compounds[idx] = full;
    } else {
      this.localData.compounds.unshift(full);
    }
    this.persistLocalStore();
    return full;
  }

  public async getCompoundArchive(limit = 16): Promise<BioChemCompoundRecord[]> {
    if (this.mode === 'postgres' && this.pool) {
      const res = await this.pool.query(
        'SELECT * FROM biochem_compounds ORDER BY updated_at DESC LIMIT $1',
        [limit],
      );
      return res.rows.map((r) => this.mapPgCompound(r));
    }

    return [...this.localData.compounds]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limit);
  }

  public async addCityEvent(
    eventType: CityEventType,
    actorName: string,
    message: string,
    district: string | null = null,
  ): Promise<CityEventRecord> {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    if (this.mode === 'postgres' && this.pool) {
      const res = await this.pool.query<{
        id: string;
        event_type: CityEventType;
        actor_name: string;
        message: string;
        district: string | null;
        created_at: Date;
      }>(
        `INSERT INTO city_events (id, event_type, actor_name, message, district)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [id, eventType, actorName, message, district],
      );
      const r = res.rows[0];
      return {
        id: r.id,
        eventType: r.event_type,
        actorName: r.actor_name,
        message: r.message,
        district: r.district,
        createdAt: r.created_at.toISOString(),
      };
    }

    const ev: CityEventRecord = {
      id,
      eventType,
      actorName,
      message,
      district,
      createdAt: now,
    };
    this.localData.events.unshift(ev);
    if (this.localData.events.length > 120) {
      this.localData.events = this.localData.events.slice(0, 120);
    }
    this.persistLocalStore();
    return ev;
  }

  public async getRecentCityEvents(limit = 30): Promise<CityEventRecord[]> {
    if (this.mode === 'postgres' && this.pool) {
      const res = await this.pool.query<{
        id: string;
        event_type: CityEventType;
        actor_name: string;
        message: string;
        district: string | null;
        created_at: Date;
      }>(
        'SELECT * FROM city_events ORDER BY created_at DESC LIMIT $1',
        [limit],
      );
      return res.rows.map((r) => ({
        id: r.id,
        eventType: r.event_type,
        actorName: r.actor_name,
        message: r.message,
        district: r.district,
        createdAt: r.created_at.toISOString(),
      }));
    }

    return this.localData.events.slice(0, limit);
  }

  private mapPgUser(row: {
    id: string;
    username: string;
    email: string | null;
    password_hash: string | null;
    is_guest: boolean;
    outfit_id: string;
    created_at: Date;
    last_seen_at: Date;
  }): UserRecord {
    return {
      id: row.id,
      username: row.username,
      email: row.email,
      passwordHash: row.password_hash,
      isGuest: row.is_guest,
      outfitId: row.outfit_id,
      createdAt: row.created_at.toISOString(),
      lastSeenAt: row.last_seen_at.toISOString(),
    };
  }

  private mapPgCompound(r: Record<string, unknown>): BioChemCompoundRecord {
    return {
      cid: Number(r.cid),
      queryName: String(r.query_name),
      normalizedName: String(r.normalized_name),
      molecularFormula: String(r.molecular_formula),
      molecularWeight: Number(r.molecular_weight),
      canonicalSmiles: String(r.canonical_smiles),
      inchiKey: String(r.inchi_key),
      xLogP: Number(r.x_log_p),
      tpsa: Number(r.tpsa),
      hBondDonorCount: Number(r.h_bond_donor_count),
      hBondAcceptorCount: Number(r.h_bond_acceptor_count),
      rotatableBondCount: Number(r.rotatable_bond_count),
      complexity: Number(r.complexity),
      image2dUrl: String(r.image_2d_url),
      pubchemRecordUrl: String(r.pubchem_record_url),
      lipinskiViolations: Number(r.lipinski_violations),
      lipinskiPass: Boolean(r.lipinski_pass),
      veberPass: Boolean(r.veber_pass),
      bbbPermeable: Boolean(r.bbb_permeable),
      discoveredBy: r.discovered_by ? String(r.discovered_by) : null,
      lookupCount: Number(r.lookup_count ?? 1),
      updatedAt:
        r.updated_at instanceof Date
          ? r.updated_at.toISOString()
          : String(r.updated_at),
    };
  }
}

export const store = new NeonViceStore();
