import type {
  CityEventRecord,
  LeaderboardEntry,
  OnlinePlayerInfo,
  SaveGameData,
} from '../types';
import type { PubChemCompoundProfile } from './BioChemService';

export interface AuthUser {
  id: string;
  username: string;
  email: string | null;
  isGuest: boolean;
  outfitId: string;
  createdAt?: string;
}

export interface SaveSummary {
  cash: number;
  reputation: number;
  missionsCompleted: number;
  packagesCollected: number;
  businessesOwned: number;
  bestCircuitMs: number | null;
  updatedAt: string;
}

export interface ServerHealthInfo {
  ok: boolean;
  storageMode: 'postgres' | 'local-fallback';
  onlinePlayers: number;
  uptimeSeconds: number;
  totalUsers: number;
  totalMissionsCompleted: number;
  totalCompoundsCached: number;
}

export interface ArchiveCompound extends PubChemCompoundProfile {
  discoveredBy: string | null;
  lookupCount: number;
  updatedAt: string;
}

type RealtimeListener = {
  onPlayers?: (players: OnlinePlayerInfo[], onlineCount: number) => void;
  onCityEvent?: (event: CityEventRecord) => void;
  onStatus?: (connected: boolean) => void;
};

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export class BackendService {
  private ws: WebSocket | null = null;
  private reconnectDelay = 1200;
  private reconnectTimer: number | null = null;
  private listeners = new Set<RealtimeListener>();
  private myClientId: string | null = null;
  public onlinePlayers: OnlinePlayerInfo[] = [];
  public onlineCount = 1;
  public wsConnected = false;

  public subscribe(listener: RealtimeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public connectRealtime(): void {
    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN ||
        this.ws.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/ws`;

    try {
      const sock = new WebSocket(wsUrl);
      this.ws = sock;

      sock.addEventListener('open', () => {
        this.wsConnected = true;
        this.reconnectDelay = 1200;
        for (const l of this.listeners) l.onStatus?.(true);
      });

      sock.addEventListener('message', (evt) => {
        try {
          const msg = JSON.parse(String(evt.data)) as {
            type: string;
            clientId?: string;
            onlineCount?: number;
            players?: OnlinePlayerInfo[];
            event?: CityEventRecord;
          };
          if (msg.type === 'welcome') {
            this.myClientId = msg.clientId ?? null;
          }
          if (msg.type === 'welcome' || msg.type === 'players') {
            this.onlineCount = Math.max(1, msg.onlineCount ?? 1);
            this.onlinePlayers = (msg.players ?? []).filter(
              (p) => p.clientId !== this.myClientId,
            );
            for (const l of this.listeners) {
              l.onPlayers?.(this.onlinePlayers, this.onlineCount);
            }
          } else if (msg.type === 'city_event' && msg.event) {
            for (const l of this.listeners) l.onCityEvent?.(msg.event);
          }
        } catch {
          // Ignore malformed WS frame
        }
      });

      sock.addEventListener('close', () => {
        this.wsConnected = false;
        this.ws = null;
        for (const l of this.listeners) l.onStatus?.(false);
        this.scheduleReconnect();
      });

      sock.addEventListener('error', () => {
        sock.close();
      });
    } catch {
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== null) return;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.reconnectDelay = Math.min(15_000, this.reconnectDelay * 1.6);
      this.connectRealtime();
    }, this.reconnectDelay);
  }

  public sendPresence(payload: {
    inGame: boolean;
    username?: string;
    district: string;
    x: number;
    z: number;
    heading: number;
    vehicle: string | null;
    wantedLevel: number;
    outfitId: string;
  }): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify({ type: 'presence', ...payload }));
  }

  public async getHealth(): Promise<ServerHealthInfo> {
    return apiJson<ServerHealthInfo>('/api/health');
  }

  public async getMe(): Promise<{
    user: AuthUser | null;
    saveSummary: SaveSummary | null;
  }> {
    return apiJson('/api/auth/me');
  }

  public async register(input: {
    username: string;
    email: string;
    password: string;
  }): Promise<{ user: AuthUser }> {
    return apiJson('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async login(input: {
    identifier: string;
    password: string;
  }): Promise<{ user: AuthUser }> {
    return apiJson('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async loginGuest(): Promise<{ user: AuthUser }> {
    return apiJson('/api/auth/guest', { method: 'POST', body: '{}' });
  }

  public async logout(): Promise<void> {
    await apiJson('/api/auth/logout', { method: 'POST', body: '{}' });
  }

  public async getCloudSave(): Promise<SaveGameData | null> {
    const res = await apiJson<{ save: { saveJson: SaveGameData } | null }>(
      '/api/saves/current',
    );
    return res.save?.saveJson ?? null;
  }

  public async putCloudSave(save: SaveGameData): Promise<void> {
    await apiJson('/api/saves/current', {
      method: 'PUT',
      body: JSON.stringify({ save }),
    });
  }

  public async deleteCloudSave(): Promise<void> {
    await apiJson('/api/saves/current', { method: 'DELETE' });
  }

  public async reportMissionComplete(
    missionId: string,
    durationMs: number | null,
  ): Promise<void> {
    await apiJson('/api/missions/complete', {
      method: 'POST',
      body: JSON.stringify({ missionId, durationMs }),
    });
  }

  public async reportWantedAlert(
    wantedLevel: number,
    district: string,
  ): Promise<void> {
    await apiJson('/api/dispatch/alert', {
      method: 'POST',
      body: JSON.stringify({ wantedLevel, district }),
    });
  }

  public async getLeaderboard(
    sort: 'reputation' | 'cash' | 'missions' | 'circuit' = 'reputation',
  ): Promise<{ entries: LeaderboardEntry[]; onlineCount: number }> {
    return apiJson(`/api/leaderboard?sort=${encodeURIComponent(sort)}`);
  }

  public async getBioChemArchive(): Promise<ArchiveCompound[]> {
    const res = await apiJson<{ compounds: ArchiveCompound[] }>(
      '/api/biochem/archive',
    );
    return res.compounds;
  }

  public async getDispatch(): Promise<{
    events: CityEventRecord[];
    onlineCount: number;
    onlinePlayers: OnlinePlayerInfo[];
  }> {
    return apiJson('/api/dispatch');
  }

  public async sendChat(
    message: string,
    district: string,
    handle?: string,
  ): Promise<CityEventRecord> {
    const res = await apiJson<{ event: CityEventRecord }>(
      '/api/dispatch/chat',
      {
        method: 'POST',
        body: JSON.stringify({ message, district, handle }),
      },
    );
    return res.event;
  }
}

export const backendService = new BackendService();
