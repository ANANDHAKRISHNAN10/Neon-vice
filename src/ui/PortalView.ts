import {
  INITIAL_BUSINESSES,
  MISSIONS,
  OUTFIT_CATALOG,
  RADIO_STATIONS,
  VEHICLE_SPECS,
  WEAPON_SPECS,
} from '../constants';
import {
  type ArchiveCompound,
  type AuthUser,
  backendService,
  type ServerHealthInfo,
} from '../services/BackendService';
import {
  fetchPubChemCompound,
  PRESET_LAB_COMPOUNDS,
  type PubChemCompoundProfile,
} from '../services/BioChemService';
import type { CityEventRecord, LeaderboardEntry } from '../types';

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDuration(ms: number | null): string {
  if (!ms || ms <= 0) return '—';
  return `${(ms / 1000).toFixed(2)}s`;
}

function formatTimeAgo(iso: string): string {
  const diff = Math.max(0, Date.now() - new Date(iso).getTime());
  const secs = Math.floor(diff / 1000);
  if (secs < 60) return `${secs}s ago`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

export interface PortalActions {
  onStartNewGame: () => void;
  onContinueGame: () => void;
  onOpenLabModal: () => void;
  onAuthSuccess: (user: AuthUser) => void;
  onLogout: () => void;
}

export class PortalView {
  private container: HTMLElement;
  private actions: PortalActions;

  private authUser: AuthUser | null = null;
  private hasSave = false;
  private onlineCount = 1;
  private health: ServerHealthInfo | null = null;
  private leaderboardSort: 'reputation' | 'cash' | 'missions' | 'circuit' =
    'reputation';
  private leaderboard: LeaderboardEntry[] = [];
  private events: CityEventRecord[] = [];
  private archive: ArchiveCompound[] = [];
  private activeLabProfile: PubChemCompoundProfile | null = null;
  private labLoading = false;
  private labError: string | null = null;

  private authModalMode: 'closed' | 'login' | 'register' = 'closed';
  private authError: string | null = null;
  private authBusy = false;
  private atlasTab: 'districts' | 'vehicles' | 'weapons' | 'empire' =
    'districts';
  private flyoverMode = false;
  private initialized = false;

  constructor(container: HTMLElement, actions: PortalActions) {
    this.container = container;
    this.actions = actions;
  }

  public async bootstrap(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    this.render();
    await this.refreshAllData();
    void this.queryPortalCompound('Lidocaine');
  }

  public setState(state: {
    authUser: AuthUser | null;
    hasSave: boolean;
    onlineCount: number;
  }): void {
    const changed =
      this.authUser?.id !== state.authUser?.id ||
      this.authUser?.username !== state.authUser?.username ||
      this.hasSave !== state.hasSave ||
      this.onlineCount !== state.onlineCount;
    this.authUser = state.authUser;
    this.hasSave = state.hasSave;
    this.onlineCount = state.onlineCount;
    if (changed) {
      this.render();
    }
  }

  public pushEvent(ev: CityEventRecord): void {
    this.events = [ev, ...this.events.filter((e) => e.id !== ev.id)].slice(
      0,
      30,
    );
    const listEl = this.container.querySelector('#nv-dispatch-list');
    if (listEl) {
      listEl.innerHTML = this.renderEventRows();
    }
  }

  public async refreshAllData(): Promise<void> {
    const [healthRes, lbRes, dispRes, archRes] = await Promise.allSettled([
      backendService.getHealth(),
      backendService.getLeaderboard(this.leaderboardSort),
      backendService.getDispatch(),
      backendService.getBioChemArchive(),
    ]);
    if (healthRes.status === 'fulfilled') this.health = healthRes.value;
    if (lbRes.status === 'fulfilled') {
      this.leaderboard = lbRes.value.entries;
      this.onlineCount = Math.max(this.onlineCount, lbRes.value.onlineCount);
    }
    if (dispRes.status === 'fulfilled') {
      this.events = dispRes.value.events;
      this.onlineCount = Math.max(this.onlineCount, dispRes.value.onlineCount);
    }
    if (archRes.status === 'fulfilled') this.archive = archRes.value;
    this.render();
  }

  private async queryPortalCompound(name: string): Promise<void> {
    this.labLoading = true;
    this.labError = null;
    this.render();
    try {
      this.activeLabProfile = await fetchPubChemCompound(name);
      this.archive = await backendService
        .getBioChemArchive()
        .catch(() => this.archive);
    } catch (err) {
      this.labError =
        err instanceof Error ? err.message : 'PubChem query failed';
    } finally {
      this.labLoading = false;
      this.render();
    }
  }

  private renderEventRows(): string {
    if (this.events.length === 0) {
      return `<div class="nvp-empty">Awaiting live VCPD scanner &amp; syndicate transmissions...</div>`;
    }
    return this.events
      .map((ev) => {
        const badgeClass =
          ev.eventType === 'wanted'
            ? 'badge-red'
            : ev.eventType === 'mission'
              ? 'badge-amber'
              : ev.eventType === 'biochem'
                ? 'badge-green'
                : ev.eventType === 'property'
                  ? 'badge-purple'
                  : 'badge-cyan';
        return `
          <div class="nvp-feed-row">
            <span class="nvp-badge ${badgeClass}">${escapeHtml(ev.eventType.toUpperCase())}</span>
            <div class="nvp-feed-body">
              <div class="nvp-feed-head">
                <strong>${escapeHtml(ev.actorName)}</strong>
                <span>${escapeHtml(ev.district || 'Neon Vice')} · ${formatTimeAgo(ev.createdAt)}</span>
              </div>
              <div class="nvp-feed-msg">${escapeHtml(ev.message)}</div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  public render(): void {
    if (this.flyoverMode) {
      this.container.innerHTML = `
        <div class="nvp-flyover-bar">
          <span>3D City Live Flyover · Neon Vice 1986</span>
          <button id="nvp-exit-flyover" class="nv-btn nv-btn-sm nv-btn-primary">Return to Portal</button>
        </div>
      `;
      this.container
        .querySelector('#nvp-exit-flyover')
        ?.addEventListener('click', () => {
          this.flyoverMode = false;
          this.render();
        });
      return;
    }

    const activeUser = this.authUser;
    const scrollTop = this.container.scrollTop;

    this.container.innerHTML = `
      <div class="nvp-page">
        <!-- STICKY TOP NAVBAR -->
        <header class="nvp-navbar">
          <div class="nvp-nav-inner">
            <a href="#nvp-hero" class="nvp-brand">
              <span class="nvp-brand-mark">NV</span>
              <span class="nvp-brand-text">NEON VICE</span>
              <span class="nvp-brand-tag">1986 ONLINE</span>
            </a>

            <nav class="nvp-nav-links" aria-label="Primary navigation">
              <a href="#nvp-leaderboard">Leaderboard</a>
              <a href="#nvp-dispatch">Live Dispatch</a>
              <a href="#nvp-biochem">Bio-Chem Lab</a>
              <a href="#nvp-atlas">City Atlas</a>
              <a href="#nvp-controls">Controls</a>
            </nav>

            <div class="nvp-nav-actions">
              <div class="nvp-status-pill" title="Live WebSocket & Database Telemetry">
                <span class="nvp-pulse-dot"></span>
                <span>${this.onlineCount} Online</span>
                <span class="nvp-sep">·</span>
                <span>${this.health?.storageMode === 'postgres' ? 'Postgres Sync' : 'Live Server'}</span>
              </div>
              ${
                activeUser
                  ? `
                    <div class="nvp-user-chip">
                      <span class="nvp-user-name">${escapeHtml(activeUser.username)}${activeUser.isGuest ? ' (Guest)' : ''}</span>
                      ${activeUser.isGuest ? `<button id="nvp-open-register" class="nv-btn nv-btn-sm nv-btn-ghost">Claim Account</button>` : ''}
                      <button id="nvp-logout-btn" class="nv-btn nv-btn-sm nv-btn-secondary">Sign Out</button>
                    </div>
                  `
                  : `
                    <button id="nvp-open-login" class="nv-btn nv-btn-sm nv-btn-secondary">Sign In</button>
                    <button id="nvp-open-register" class="nv-btn nv-btn-sm nv-btn-primary">Create Account</button>
                  `
              }
            </div>
          </div>
        </header>

        <!-- HERO OVER LIVE 3D CITY -->
        <section id="nvp-hero" class="nvp-hero">
          <div class="nv-title-scrim nvp-hero-card">
            <div class="nv-kicker">1986 RETRO-TROPICAL OPEN-WORLD ACTION · CLOUD &amp; MULTIPLAYER</div>
            <svg class="nv-logo-svg" viewBox="0 0 680 150" fill="none" xmlns="http://www.w3.org/2000/svg" aria-label="Neon Vice">
              <defs>
                <linearGradient id="nvGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stop-color="#00F0FF" />
                  <stop offset="50%" stop-color="#FF2A85" />
                  <stop offset="100%" stop-color="#FFBE0B" />
                </linearGradient>
              </defs>
              <text x="50%" y="92" text-anchor="middle" fill="url(#nvGrad)" font-family="'Chakra Petch', sans-serif" font-weight="700" font-style="italic" font-size="92" letter-spacing="6">NEON VICE</text>
              <line x1="90" y1="114" x2="590" y2="114" stroke="#00F0FF" stroke-width="3" stroke-opacity="0.7" />
              <text x="50%" y="140" text-anchor="middle" fill="#F8FAFC" font-family="'Plus Jakarta Sans', sans-serif" font-weight="600" font-size="16" letter-spacing="10">CITY OF SYNDICATES &amp; SUNSETS</text>
            </svg>
            <p class="nv-title-subtitle">
              Drive 7 vehicle classes across 5 districts, tune into 4 procedural synthwave stations, outrun 5-star VCPD pursuits, sync your criminal empire to PostgreSQL cloud saves, and analyze contraband molecules via live PubChem telemetry.
            </p>
            <div class="nv-title-actions">
              <button id="btn-start-game" class="nv-btn nv-btn-primary">Enter Neon Vice (New Game)</button>
              <button id="btn-continue-game" class="nv-btn nv-btn-secondary" style="display: ${this.hasSave ? 'inline-flex' : 'none'};">Continue Saved Empire</button>
              ${
                !activeUser
                  ? `<button id="nvp-guest-play" class="nv-btn nv-btn-ghost">Quick Guest Cloud Session</button>`
                  : `<button id="btn-title-biochem" class="nv-btn nv-btn-ghost">Open 3D Lab Terminal</button>`
              }
              <button id="nvp-flyover-btn" class="nv-btn nv-btn-secondary">3D City Flyover</button>
            </div>

            <div class="nvp-kpi-strip tabular-nums">
              <div class="nvp-kpi-item">
                <span>Online Operatives</span>
                <strong>${this.onlineCount}</strong>
              </div>
              <div class="nvp-kpi-item">
                <span>Registered Kingpins</span>
                <strong>${this.health?.totalUsers ?? '—'}</strong>
              </div>
              <div class="nvp-kpi-item">
                <span>Missions Cleared</span>
                <strong>${this.health?.totalMissionsCompleted ?? '—'}</strong>
              </div>
              <div class="nvp-kpi-item">
                <span>Compounds Indexed</span>
                <strong>${this.health?.totalCompoundsCached ?? '—'}</strong>
              </div>
            </div>

            <div class="nv-control-hint-line">
              WASD Move / Drive · Click Canvas to Lock Mouse Camera · E / F Enter Vehicle or Interact · Space Jump / Drift · Tab Weapons · M City Map
            </div>
          </div>
        </section>

        <!-- MAIN PORTAL SECTIONS -->
        <main class="nvp-main">
          <!-- 1. LEADERBOARD & LIVE DISPATCH GRID -->
          <section class="nvp-two-col">
            <div id="nvp-leaderboard" class="nvp-panel">
              <div class="nvp-panel-head">
                <div>
                  <h2>Global Syndicate Leaderboard</h2>
                  <p>Live PostgreSQL rankings across all operatives &amp; speedrunners</p>
                </div>
                <button id="nvp-refresh-all" class="nv-btn nv-btn-sm nv-btn-secondary">Refresh</button>
              </div>
              <div class="nv-segmented-bar nvp-mb">
                <button class="nv-seg-btn ${this.leaderboardSort === 'reputation' ? 'active' : ''}" data-lb-sort="reputation">Reputation</button>
                <button class="nv-seg-btn ${this.leaderboardSort === 'cash' ? 'active' : ''}" data-lb-sort="cash">Net Worth</button>
                <button class="nv-seg-btn ${this.leaderboardSort === 'missions' ? 'active' : ''}" data-lb-sort="missions">Missions</button>
                <button class="nv-seg-btn ${this.leaderboardSort === 'circuit' ? 'active' : ''}" data-lb-sort="circuit">Outrun Lap</button>
              </div>
              <div class="nvp-table-wrap">
                <table class="nvp-table tabular-nums">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Operative</th>
                      <th>Rep</th>
                      <th>Cash</th>
                      <th>Missions</th>
                      <th>Circuit</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${
                      this.leaderboard.length === 0
                        ? `<tr><td colspan="6" class="nvp-empty">No cloud-synced operatives yet — start playing and save to claim #1!</td></tr>`
                        : this.leaderboard
                            .map((row) => {
                              const outfit =
                                OUTFIT_CATALOG.find((o) => o.id === row.outfitId)
                                  ?.name ?? 'Pastel Suit';
                              return `
                                <tr>
                                  <td class="nvp-rank">${row.rank <= 3 ? `★ #${row.rank}` : `#${row.rank}`}</td>
                                  <td>
                                    <div class="nvp-op-cell">
                                      <span class="nvp-op-name">${escapeHtml(row.username)}</span>
                                      ${row.isOnline ? `<span class="nvp-live-tag">LIVE</span>` : ''}
                                    </div>
                                    <div class="nvp-op-sub">${escapeHtml(outfit)} · ${row.businessesOwned}/4 Assets</div>
                                  </td>
                                  <td>${row.reputation.toLocaleString()}</td>
                                  <td style="color:#10b981;">$${row.cash.toLocaleString()}</td>
                                  <td>${row.missionsCompleted}/${MISSIONS.length}</td>
                                  <td>${formatDuration(row.bestCircuitMs)}</td>
                                </tr>
                              `;
                            })
                            .join('')
                    }
                  </tbody>
                </table>
              </div>
            </div>

            <!-- LIVE VCPD DISPATCH & RADIO CHAT -->
            <div id="nvp-dispatch" class="nvp-panel">
              <div class="nvp-panel-head">
                <div>
                  <h2>Live Vice Scanner &amp; Radio Comms</h2>
                  <p>Real-time WebSocket stream of pursuits, takeovers &amp; radio chat</p>
                </div>
                <span class="nvp-badge badge-cyan">WS LIVE</span>
              </div>
              <div id="nv-dispatch-list" class="nvp-feed-list">
                ${this.renderEventRows()}
              </div>
              <form id="nvp-chat-form" class="nvp-chat-form">
                <input
                  id="nvp-chat-input"
                  type="text"
                  maxlength="180"
                  class="nvp-input"
                  placeholder="${activeUser ? `Broadcast as ${escapeHtml(activeUser.username)}...` : 'Broadcast tactical radio message...'}"
                />
                <button type="submit" class="nv-btn nv-btn-sm nv-btn-primary">Transmit</button>
              </form>
            </div>
          </section>

          <!-- 2. PORT VICE BIO-CHEM FORENSIC LAB & ARCHIVE -->
          <section id="nvp-biochem" class="nvp-panel">
            <div class="nvp-panel-head">
              <div>
                <h2>Port Vice Bio-Chem Forensic Workbench &amp; Shared Archive</h2>
                <p>Server-cached NCBI PubChem PUG REST analyzer · Lipinski Rule of 5 · Veber &amp; CNS permeability</p>
              </div>
              <div class="nvp-chip-row">
                ${PRESET_LAB_COMPOUNDS.map(
                  (name) =>
                    `<button class="nv-seg-btn ${this.activeLabProfile?.queryName.toLowerCase() === name.toLowerCase() ? 'active' : ''}" data-portal-chem="${escapeHtml(name)}">${escapeHtml(name)}</button>`,
                ).join('')}
              </div>
            </div>

            <form id="nvp-chem-form" class="nvp-chem-search">
              <input
                id="nvp-chem-input"
                type="text"
                class="nvp-input"
                value="${escapeHtml(this.activeLabProfile?.queryName ?? 'Lidocaine')}"
                placeholder="Query any compound in PubChem (e.g. Lidocaine, Dopamine, Caffeine, Aspirin)..."
              />
              <button type="submit" class="nv-btn nv-btn-sm nv-btn-primary">Analyze Compound</button>
            </form>

            ${
              this.labLoading
                ? `<div class="nvp-empty">Querying Port Vice server &amp; NCBI PubChem REST API...</div>`
                : this.labError
                  ? `<div class="nvp-empty" style="color:#f43f5e;">${escapeHtml(this.labError)}</div>`
                  : this.activeLabProfile
                    ? `
                <div class="nvp-chem-grid">
                  <div class="nvp-chem-card">
                    <img src="${escapeHtml(this.activeLabProfile.image2dUrl)}" alt="2D Structure of ${escapeHtml(this.activeLabProfile.queryName)}" referrerpolicy="no-referrer" />
                    <div class="nvp-chem-links">
                      <span>CID ${this.activeLabProfile.cid} ${this.activeLabProfile.fromCache ? '· Postgres Cached' : '· Live PubChem'}</span>
                      <a href="${escapeHtml(this.activeLabProfile.pubchemRecordUrl)}" target="_blank" rel="noopener noreferrer">PubChem Record ↗</a>
                    </div>
                  </div>
                  <div class="nvp-chem-details tabular-nums">
                    <div class="nvp-chem-head">
                      <h3>${escapeHtml(this.activeLabProfile.queryName)} · ${escapeHtml(this.activeLabProfile.molecularFormula)}</h3>
                      <span class="nvp-badge ${this.activeLabProfile.lipinskiPass ? 'badge-green' : 'badge-amber'}">
                        ${this.activeLabProfile.lipinskiPass ? 'Lipinski Pass' : `Lipinski Alert (${this.activeLabProfile.lipinskiViolations})`}
                      </span>
                    </div>
                    <div class="nvp-metric-grid">
                      <div><span>Molecular Weight</span><strong>${this.activeLabProfile.molecularWeight.toFixed(2)} g/mol</strong></div>
                      <div><span>XLogP</span><strong>${this.activeLabProfile.xLogP.toFixed(2)}</strong></div>
                      <div><span>TPSA</span><strong>${this.activeLabProfile.tpsa.toFixed(1)} Å²</strong></div>
                      <div><span>HBD / HBA</span><strong>${this.activeLabProfile.hBondDonorCount} / ${this.activeLabProfile.hBondAcceptorCount}</strong></div>
                      <div><span>Veber Bioavailability</span><strong>${this.activeLabProfile.veberPass ? 'Pass' : 'High Flex'}</strong></div>
                      <div><span>BBB Forecast</span><strong>${this.activeLabProfile.bbbPermeable ? 'CNS Active' : 'Peripheral'}</strong></div>
                    </div>
                    <div class="nvp-smiles">
                      <span>Canonical SMILES:</span>
                      <code>${escapeHtml(this.activeLabProfile.canonicalSmiles)}</code>
                    </div>
                  </div>
                </div>
              `
                    : ''
            }

            <div class="nvp-archive-strip">
              <div class="nvp-archive-title">Community Verified Forensic Compounds (${this.archive.length})</div>
              <div class="nvp-archive-cards">
                ${
                  this.archive.length === 0
                    ? `<span class="nvp-empty">Search a compound above to add it to the shared Postgres archive.</span>`
                    : this.archive
                        .slice(0, 6)
                        .map(
                          (c) => `
                          <button class="nvp-archive-card" data-portal-chem="${escapeHtml(c.queryName)}">
                            <strong>${escapeHtml(c.queryName)}</strong>
                            <span>${escapeHtml(c.molecularFormula)} · CID ${c.cid}</span>
                            <em>${c.lookupCount} assays · ${escapeHtml(c.discoveredBy || 'Lab')}</em>
                          </button>
                        `,
                        )
                        .join('')
                }
              </div>
            </div>
          </section>

          <!-- 3. CITY ATLAS (DISTRICTS, VEHICLES, WEAPONS, EMPIRE) -->
          <section id="nvp-atlas" class="nvp-panel">
            <div class="nvp-panel-head">
              <div>
                <h2>Neon Vice 1986 City Atlas</h2>
                <p>Explore every district, vehicle spec, tactical weapon, and acquirable syndicate property</p>
              </div>
              <div class="nv-segmented-bar" style="max-width: 480px;">
                <button class="nv-seg-btn ${this.atlasTab === 'districts' ? 'active' : ''}" data-atlas-tab="districts">Districts &amp; Story</button>
                <button class="nv-seg-btn ${this.atlasTab === 'vehicles' ? 'active' : ''}" data-atlas-tab="vehicles">7 Vehicles</button>
                <button class="nv-seg-btn ${this.atlasTab === 'weapons' ? 'active' : ''}" data-atlas-tab="weapons">5 Weapons</button>
                <button class="nv-seg-btn ${this.atlasTab === 'empire' ? 'active' : ''}" data-atlas-tab="empire">4 Properties</button>
              </div>
            </div>
            <div class="nvp-atlas-grid">
              ${this.renderAtlasCards()}
            </div>
          </section>

          <!-- 4. CONTROLS, RADIO & TECH STACK -->
          <section id="nvp-controls" class="nvp-two-col">
            <div class="nvp-panel">
              <h2>Field Controls &amp; Synthwave Radio</h2>
              <div class="nvp-controls-list">
                <div><span>W A S D / Arrows</span><strong>Walk, Sprint (+Shift), or Drive</strong></div>
                <div><span>Click Viewport / Mouse</span><strong>Lock 360° Camera Look &amp; Aim</strong></div>
                <div><span>Left Click / R</span><strong>Fire Weapon / Reload Magazine</strong></div>
                <div><span>E or F</span><strong>Enter/Exit Vehicle &amp; Zone Interact</strong></div>
                <div><span>Space</span><strong>Jump (On Foot) / Handbrake Drift (Driving)</strong></div>
                <div><span>Q · Tab · M · H</span><strong>Radio · Weapons · City Map · Toggle Dock</strong></div>
              </div>
              <div class="nvp-radio-strip">
                ${RADIO_STATIONS.filter((r) => r.bpm > 0)
                  .map(
                    (r) =>
                      `<div class="nvp-radio-pill"><strong>${escapeHtml(r.name)}</strong><span>${escapeHtml(r.genre)} · ${r.bpm} BPM</span></div>`,
                  )
                  .join('')}
              </div>
            </div>

            <div class="nvp-panel">
              <h2>Architecture &amp; Server Telemetry</h2>
              <p style="color:#cbd5e1;font-size:14px;line-height:1.6;margin:0 0 14px;">
                Built with Three.js &amp; WebGL procedural city architecture, real-time WebSocket operative presence &amp; scanner dispatch, Web Audio procedural synthwave radio, and a Node.js + PostgreSQL cloud backend.
              </p>
              <div class="nvp-controls-list tabular-nums">
                <div><span>Server Status</span><strong style="color:#10b981;">${this.health?.ok ? 'ONLINE & HEALTHY' : 'CONNECTING'}</strong></div>
                <div><span>Database Engine</span><strong>${this.health?.storageMode === 'postgres' ? 'PostgreSQL (Managed)' : 'Local Dev Store'}</strong></div>
                <div><span>Server Uptime</span><strong>${this.health ? `${this.health.uptimeSeconds}s` : '—'}</strong></div>
                <div><span>Active WebSockets</span><strong>${this.onlineCount} connected</strong></div>
              </div>
            </div>
          </section>
        </main>

        <footer class="nvp-footer">
          <span>NEON VICE 1986 · Open-World WebGL + PostgreSQL + WebSockets</span>
          <span>Ocean Drive · Vice Downtown · Starlight West · Port Vice Harbor · Vice Airport</span>
        </footer>

        ${this.renderAuthModal()}
      </div>
    `;

    this.container.scrollTop = scrollTop;
    this.bindEvents();
  }

  private renderAtlasCards(): string {
    if (this.atlasTab === 'districts') {
      return MISSIONS.map(
        (m) => `
          <article class="nvp-atlas-card">
            <div class="nvp-atlas-top">
              <span class="nvp-badge badge-cyan">${escapeHtml(m.district)}</span>
              <strong style="color:#10b981;">+$${m.rewardCash.toLocaleString()}</strong>
            </div>
            <h3>${escapeHtml(m.title)}</h3>
            <p>${escapeHtml(m.description)}</p>
            <div class="nvp-atlas-meta">Contact: ${escapeHtml(m.giver)} · +${m.rewardReputation} REP</div>
          </article>
        `,
      ).join('');
    }
    if (this.atlasTab === 'vehicles') {
      return Object.values(VEHICLE_SPECS)
        .map(
          (v) => `
          <article class="nvp-atlas-card">
            <div class="nvp-atlas-top">
              <span class="nvp-badge badge-amber">${v.isWaterOnly ? 'MARINE' : 'STREET'}</span>
              <strong>$${v.price.toLocaleString()}</strong>
            </div>
            <h3>${escapeHtml(v.name)}</h3>
            <div class="nvp-atlas-meta">Top Speed ${Math.round(v.maxSpeed * 3.2)} MPH · Armor ${v.maxHealth} HP · Turn ${v.turnSpeed}x</div>
          </article>
        `,
        )
        .join('');
    }
    if (this.atlasTab === 'weapons') {
      return Object.values(WEAPON_SPECS)
        .map(
          (w) => `
          <article class="nvp-atlas-card">
            <div class="nvp-atlas-top">
              <span class="nvp-badge badge-red">${w.isMelee ? 'MELEE' : 'FIREARM'}</span>
              <strong>${w.price === 0 ? 'FREE' : `$${w.price.toLocaleString()}`}</strong>
            </div>
            <h3>${escapeHtml(w.name)}</h3>
            <div class="nvp-atlas-meta">Damage ${w.damage} · Fire Rate ${w.fireRate}/s · Range ${w.range}m</div>
          </article>
        `,
        )
        .join('');
    }
    return INITIAL_BUSINESSES.map(
      (b) => `
        <article class="nvp-atlas-card">
          <div class="nvp-atlas-top">
            <span class="nvp-badge badge-purple">${escapeHtml(b.district)}</span>
            <strong style="color:#10b981;">+$${b.incomePerMinute}/min</strong>
          </div>
          <h3>${escapeHtml(b.name)}</h3>
          <p>${escapeHtml(b.description)}</p>
          <div class="nvp-atlas-meta">Acquisition Price: $${b.price.toLocaleString()}</div>
        </article>
      `,
    ).join('');
  }

  private renderAuthModal(): string {
    if (this.authModalMode === 'closed') return '';
    const isReg = this.authModalMode === 'register';
    return `
      <div class="nv-modal-backdrop" id="nvp-auth-backdrop" style="position:fixed;">
        <div class="nv-modal-card" style="max-width:440px;">
          <div class="nv-modal-header">
            <h2 class="nv-modal-title">${isReg ? 'Create Syndicate Account' : 'Operative Sign In'}</h2>
            <button id="nvp-auth-close" class="nv-close-btn">Close</button>
          </div>
          <p style="font-size:13px;color:#94a3b8;margin:0 0 14px;">
            ${
              isReg
                ? 'Save your criminal empire to PostgreSQL, climb the global leaderboard, and sync across browsers.'
                : 'Sign in with your operative handle or email to restore your Cloud Empire.'
            }
          </p>
          <form id="nvp-auth-form" class="nv-settings-stack">
            ${
              isReg
                ? `
              <div class="nv-setting-row">
                <label>Operative Handle (3–24 chars)</label>
                <input id="nvp-auth-user" type="text" required minlength="3" maxlength="24" class="nvp-input" placeholder="e.g. Tommy_Vance86" />
              </div>
              <div class="nv-setting-row">
                <label>Email Address</label>
                <input id="nvp-auth-email" type="email" required class="nvp-input" placeholder="operative@neonvice.city" />
              </div>
            `
                : `
              <div class="nv-setting-row">
                <label>Operative Handle or Email</label>
                <input id="nvp-auth-ident" type="text" required class="nvp-input" placeholder="Tommy_Vance86" />
              </div>
            `
            }
            <div class="nv-setting-row">
              <label>Password (min 6 chars)</label>
              <input id="nvp-auth-pass" type="password" required minlength="6" class="nvp-input" placeholder="••••••••" />
            </div>
            ${this.authError ? `<div style="color:#f43f5e;font-size:13px;">${escapeHtml(this.authError)}</div>` : ''}
            <div class="nv-modal-actions">
              <button type="submit" class="nv-btn nv-btn-primary" ${this.authBusy ? 'disabled' : ''}>
                ${this.authBusy ? 'Connecting...' : isReg ? 'Register & Sync' : 'Sign In'}
              </button>
              <button type="button" id="nvp-auth-switch" class="nv-btn nv-btn-secondary">
                ${isReg ? 'Have an account? Sign In' : 'Need an account? Register'}
              </button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  private bindEvents(): void {
    this.container
      .querySelector('#btn-start-game')
      ?.addEventListener('click', () => this.actions.onStartNewGame());
    this.container
      .querySelector('#btn-continue-game')
      ?.addEventListener('click', () => this.actions.onContinueGame());
    this.container
      .querySelector('#btn-title-biochem')
      ?.addEventListener('click', () => this.actions.onOpenLabModal());
    this.container
      .querySelector('#nvp-flyover-btn')
      ?.addEventListener('click', () => {
        this.flyoverMode = true;
        this.render();
      });

    this.container
      .querySelector('#nvp-open-login')
      ?.addEventListener('click', () => {
        this.authError = null;
        this.authModalMode = 'login';
        this.render();
      });
    this.container
      .querySelector('#nvp-open-register')
      ?.addEventListener('click', () => {
        this.authError = null;
        this.authModalMode = 'register';
        this.render();
      });
    this.container
      .querySelector('#nvp-logout-btn')
      ?.addEventListener('click', () => this.actions.onLogout());

    this.container
      .querySelector('#nvp-guest-play')
      ?.addEventListener('click', async () => {
        try {
          const { user } = await backendService.loginGuest();
          this.actions.onAuthSuccess(user);
          this.actions.onStartNewGame();
        } catch {
          this.actions.onStartNewGame();
        }
      });

    this.container
      .querySelector('#nvp-refresh-all')
      ?.addEventListener('click', () => void this.refreshAllData());

    this.container.querySelectorAll('[data-lb-sort]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sort = (btn as HTMLElement).dataset.lbSort as
          | 'reputation'
          | 'cash'
          | 'missions'
          | 'circuit';
        this.leaderboardSort = sort;
        void this.refreshAllData();
      });
    });

    this.container.querySelectorAll('[data-atlas-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.atlasTab = (btn as HTMLElement).dataset.atlasTab as
          | 'districts'
          | 'vehicles'
          | 'weapons'
          | 'empire';
        this.render();
      });
    });

    this.container.querySelectorAll('[data-portal-chem]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const name = (btn as HTMLElement).dataset.portalChem!;
        void this.queryPortalCompound(name);
      });
    });

    const chemForm = this.container.querySelector('#nvp-chem-form');
    const chemInput = this.container.querySelector(
      '#nvp-chem-input',
    ) as HTMLInputElement | null;
    chemForm?.addEventListener('submit', (e) => {
      e.preventDefault();
      if (chemInput?.value.trim()) {
        void this.queryPortalCompound(chemInput.value.trim());
      }
    });

    const chatForm = this.container.querySelector('#nvp-chat-form');
    const chatInput = this.container.querySelector(
      '#nvp-chat-input',
    ) as HTMLInputElement | null;
    chatForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const msg = chatInput?.value.trim();
      if (!msg) return;
      if (chatInput) chatInput.value = '';
      try {
        await backendService.sendChat(
          msg,
          'Portal Lobby',
          this.authUser?.username,
        );
      } catch {
        // Ignore rate-limit noise
      }
    });

    // Auth Modal Events
    this.container
      .querySelector('#nvp-auth-close')
      ?.addEventListener('click', () => {
        this.authModalMode = 'closed';
        this.render();
      });
    this.container
      .querySelector('#nvp-auth-switch')
      ?.addEventListener('click', () => {
        this.authError = null;
        this.authModalMode =
          this.authModalMode === 'register' ? 'login' : 'register';
        this.render();
      });

    const authForm = this.container.querySelector('#nvp-auth-form');
    authForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      this.authBusy = true;
      this.authError = null;
      this.render();
      try {
        const pass = (
          this.container.querySelector('#nvp-auth-pass') as HTMLInputElement
        )?.value;
        if (this.authModalMode === 'register') {
          const username = (
            this.container.querySelector('#nvp-auth-user') as HTMLInputElement
          )?.value;
          const email = (
            this.container.querySelector('#nvp-auth-email') as HTMLInputElement
          )?.value;
          const { user } = await backendService.register({
            username,
            email,
            password: pass,
          });
          this.authModalMode = 'closed';
          this.actions.onAuthSuccess(user);
          void this.refreshAllData();
        } else {
          const identifier = (
            this.container.querySelector('#nvp-auth-ident') as HTMLInputElement
          )?.value;
          const { user } = await backendService.login({
            identifier,
            password: pass,
          });
          this.authModalMode = 'closed';
          this.actions.onAuthSuccess(user);
          void this.refreshAllData();
        }
      } catch (err) {
        this.authError =
          err instanceof Error ? err.message : 'Authentication failed';
      } finally {
        this.authBusy = false;
        this.render();
      }
    });
  }
}
