import crypto from 'crypto';
import type { Server as HttpServer, IncomingMessage } from 'http';
import { WebSocket, WebSocketServer } from 'ws';
import {
  checkRateLimit,
  parseCookieHeader,
  sanitizePlainText,
  verifySessionToken,
} from './auth.js';
import { store } from './db.js';
import type { CityEventRecord } from './types.js';

export interface OnlinePlayerPresence {
  clientId: string;
  userId: string | null;
  username: string;
  inGame: boolean;
  district: string;
  x: number;
  z: number;
  heading: number;
  vehicle: string | null;
  wantedLevel: number;
  outfitId: string;
  updatedAt: number;
}

interface TrackedSocket {
  ws: WebSocket;
  presence: OnlinePlayerPresence;
  alive: boolean;
}

class CityRealtimeHub {
  private wss: WebSocketServer | null = null;
  private clients = new Map<string, TrackedSocket>();
  private heartbeatTimer: NodeJS.Timeout | null = null;

  public attach(server: HttpServer): void {
    this.wss = new WebSocketServer({ server, path: '/ws' });

    this.wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
      const cookies = parseCookieHeader(req.headers.cookie);
      const session = verifySessionToken(cookies.nv_session);
      const clientId = crypto.randomUUID();

      const presence: OnlinePlayerPresence = {
        clientId,
        userId: session?.uid ?? null,
        username: session?.username ?? `Guest_${clientId.slice(0, 4).toUpperCase()}`,
        inGame: false,
        district: 'Portal Lobby',
        x: 62,
        z: 18,
        heading: 0,
        vehicle: null,
        wantedLevel: 0,
        outfitId: 'miami_pastel',
        updatedAt: Date.now(),
      };

      const tracked: TrackedSocket = { ws, presence, alive: true };
      this.clients.set(clientId, tracked);

      ws.on('pong', () => {
        tracked.alive = true;
      });

      this.sendJson(ws, {
        type: 'welcome',
        clientId,
        onlineCount: this.clients.size,
        players: this.getOnlinePlayers(),
      });
      this.broadcastPresence();

      ws.on('message', (raw) => {
        void this.handleMessage(tracked, raw.toString('utf8'));
      });

      ws.on('close', () => {
        this.clients.delete(clientId);
        this.broadcastPresence();
      });

      ws.on('error', () => {
        this.clients.delete(clientId);
      });
    });

    this.heartbeatTimer = setInterval(() => {
      for (const [id, c] of this.clients) {
        if (!c.alive) {
          c.ws.terminate();
          this.clients.delete(id);
          continue;
        }
        c.alive = false;
        c.ws.ping();
      }
    }, 25_000);
  }

  private async handleMessage(
    client: TrackedSocket,
    rawText: string,
  ): Promise<void> {
    if (rawText.length > 2048) return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      return;
    }

    if (msg.type === 'presence') {
      const p = client.presence;
      p.inGame = Boolean(msg.inGame);
      if (typeof msg.username === 'string' && !p.userId) {
        const clean = sanitizePlainText(msg.username, 24);
        if (clean.length >= 3) p.username = clean;
      }
      if (typeof msg.district === 'string') {
        p.district = sanitizePlainText(msg.district, 48) || 'Neon Vice';
      }
      if (typeof msg.x === 'number' && Number.isFinite(msg.x)) {
        p.x = Math.max(-260, Math.min(260, msg.x));
      }
      if (typeof msg.z === 'number' && Number.isFinite(msg.z)) {
        p.z = Math.max(-260, Math.min(260, msg.z));
      }
      if (typeof msg.heading === 'number' && Number.isFinite(msg.heading)) {
        p.heading = msg.heading;
      }
      p.vehicle =
        typeof msg.vehicle === 'string'
          ? sanitizePlainText(msg.vehicle, 32)
          : null;
      if (typeof msg.wantedLevel === 'number') {
        p.wantedLevel = Math.max(0, Math.min(5, Math.round(msg.wantedLevel)));
      }
      if (typeof msg.outfitId === 'string') {
        p.outfitId = sanitizePlainText(msg.outfitId, 32) || 'miami_pastel';
      }
      p.updatedAt = Date.now();
      this.broadcastPresence();
      return;
    }

    if (msg.type === 'chat') {
      if (!checkRateLimit(`ws-chat:${client.presence.clientId}`, 5, 10_000)) {
        return;
      }
      const text = sanitizePlainText(msg.message, 180);
      if (!text) return;
      const ev = await store.addCityEvent(
        'chat',
        client.presence.username,
        text,
        client.presence.district,
      );
      this.broadcastCityEvent(ev);
    }
  }

  public syncSessionUsername(userId: string, username: string): void {
    for (const c of this.clients.values()) {
      if (c.presence.userId === userId) {
        c.presence.username = username;
      }
    }
    this.broadcastPresence();
  }

  public getOnlineCount(): number {
    return this.clients.size;
  }

  public getOnlineUserIds(): Set<string> {
    const ids = new Set<string>();
    for (const c of this.clients.values()) {
      if (c.presence.userId) ids.add(c.presence.userId);
    }
    return ids;
  }

  public getOnlinePlayers(): OnlinePlayerPresence[] {
    return Array.from(this.clients.values()).map((c) => c.presence);
  }

  public broadcastPresence(): void {
    const payload = JSON.stringify({
      type: 'players',
      onlineCount: this.clients.size,
      players: this.getOnlinePlayers(),
    });
    for (const c of this.clients.values()) {
      if (c.ws.readyState === WebSocket.OPEN) {
        c.ws.send(payload);
      }
    }
  }

  public broadcastCityEvent(event: CityEventRecord): void {
    const payload = JSON.stringify({ type: 'city_event', event });
    for (const c of this.clients.values()) {
      if (c.ws.readyState === WebSocket.OPEN) {
        c.ws.send(payload);
      }
    }
  }

  private sendJson(ws: WebSocket, obj: unknown): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(obj));
    }
  }

  public dispose(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
    }
    this.wss?.close();
  }
}

export const cityHub = new CityRealtimeHub();
