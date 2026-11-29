// apps/server/src/multiplayer/rooms/RunAliveRoom.ts
import { Room, Client, ServerError, CloseCode } from '@colyseus/core';
import crypto from 'node:crypto';
import {
  GameRoomState,
  PlayerState,
  ChatMessageState,
  NoticeBoardEventState,
  MatchSettingsState,
} from '../schema/GameRoomState.js';
import { verifyAccessToken } from '../../modules/auth/auth.service.js';
import { query } from '../../db/pool.js';
import { logger } from '../../logger.js';
import { haversineDistanceM } from '../../modules/locations/locations.service.js';
import { calculateEffectiveDistance, computeNextDangerBand } from '../../modules/danger/danger.service.js';
import {
  GameStatus,
  LocationFreshness,
  DangerBand,
  SocketEvent,
} from '@runalive/shared';
import { emitToParty, emitToGame } from '../../realtime/socket.server.js';
import { resolvePartyId } from '../../modules/parties/parties.service.js';

export interface RoomAuthData {
  userId: string;
  displayName: string;
}

export interface BufferedLocation {
  latitude: number;
  longitude: number;
  accuracy: number;
  heading: number;
  speed: number;
  timestamp: number;
  receivedAt: number;
}

export class RunAliveRoom extends Room<{ state: GameRoomState }> {
  override maxClients = 50;

  private bufferedLocations = new Map<string, BufferedLocation>();
  private clientUserMap = new Map<string, string>(); // client.sessionId -> userId
  private userClientMap = new Map<string, Client>(); // userId -> client
  private countdownSeconds = 5;

  override onCreate(options: {
    sessionId?: string;
    gameId?: string;
    joinCode?: string;
    name?: string;
    maxPlayers?: number;
    mapId?: string;
    durationMinutes?: number;
    totalRounds?: number;
    hiderHeadstartSeconds?: number;
    allowTeamSwitching?: boolean;
    lockWhenMatchStarts?: boolean;
    revealSeekersOnMap?: boolean;
    liveLocationIntelligence?: boolean;
    locationRefreshIntervalSec?: number;
    locationRefreshTier?: string;
    centerLat?: number;
    centerLng?: number;
    radiusMeters?: number;
    shape?: string;
    rectWidth?: number;
    rectHeight?: number;
    rectRotation?: number;
    polygonPointsJson?: string;
    dangerZoneStartRadiusM?: number;
    dangerZoneFinalRadiusM?: number;
    dangerZoneShrinkScheduleSec?: number;
    catchProximityMeters?: number;
  }) {
    this.setState(new GameRoomState());

    const sessionId = options.sessionId || options.gameId || this.roomId;
    this.state.sessionId = sessionId;
    this.state.joinCode = options.joinCode || this.generateJoinCode();
    this.state.status = 'WAITING';

    // Authoritative Match Settings
    const s = this.state.settings;
    s.sessionName = options.name || 'Campus Survival Run';
    s.maxPlayers = options.maxPlayers ? Math.max(2, Math.min(50, options.maxPlayers)) : 16;
    this.maxClients = s.maxPlayers;
    s.mapId = options.mapId || 'CAMPUS_MAIN';
    s.durationMinutes = options.durationMinutes ? Math.max(1, Math.min(120, options.durationMinutes)) : 15;
    this.state.timeRemainingSec = s.durationMinutes * 60;
    s.totalRounds = options.totalRounds ? Math.max(1, Math.min(5, options.totalRounds)) : 2;
    s.hiderHeadstartSeconds = options.hiderHeadstartSeconds !== undefined ? options.hiderHeadstartSeconds : 60;
    s.allowTeamSwitching = options.allowTeamSwitching !== undefined ? options.allowTeamSwitching : true;
    s.lockWhenMatchStarts = options.lockWhenMatchStarts !== undefined ? options.lockWhenMatchStarts : true;
    s.revealSeekersOnMap = options.revealSeekersOnMap !== undefined ? options.revealSeekersOnMap : true;
    s.liveLocationIntelligence = options.liveLocationIntelligence !== undefined ? options.liveLocationIntelligence : true;

    const interval = options.locationRefreshIntervalSec || 10;
    s.locationRefreshIntervalSec = Math.max(3, Math.min(60, interval));
    s.locationRefreshTier = options.locationRefreshTier || 'NORMAL';
    this.state.nextLocationBroadcastTime = Date.now() + s.locationRefreshIntervalSec * 1000;

    // Perimeter / Danger Zone Settings
    const p = this.state.perimeter;
    p.shape = options.shape || 'CIRCLE';
    p.centerLat = options.centerLat || 28.4595;
    p.centerLng = options.centerLng || 77.5135;
    p.currentRadius = options.radiusMeters || options.dangerZoneStartRadiusM || 500;
    p.targetRadius = options.dangerZoneFinalRadiusM || 150;
    p.rectWidth = options.rectWidth || 600;
    p.rectHeight = options.rectHeight || 600;
    p.rectRotation = options.rectRotation || 0;
    p.polygonPointsJson = options.polygonPointsJson || '[]';
    p.shrinkIntervalSec = options.dangerZoneShrinkScheduleSec || 180;
    p.shrinkDurationSec = 60;

    s.dangerZoneStartRadiusM = p.currentRadius;
    s.dangerZoneFinalRadiusM = p.targetRadius;
    s.dangerZoneShrinkScheduleSec = p.shrinkIntervalSec;
    s.catchProximityMeters = options.catchProximityMeters || 15;

    this.setupMessageHandlers();

    // 1-second authoritative simulation loop
    this.setSimulationInterval((deltaTime) => this.onSimulationTick(deltaTime), 1000);

    // Initial Notice Board Log
    this.publishNotice(
      'INFO',
      'ROOM INITIALIZED',
      `Room ${this.state.joinCode} created. Max capacity: ${s.maxPlayers} operators.`
    );

    logger.info(
      { roomId: this.roomId, sessionId: this.state.sessionId, joinCode: this.state.joinCode },
      '🎮 Authoritative RunAliveRoom created'
    );
  }

  override async onAuth(
    _client: Client,
    options: { token?: string; userId?: string; displayName?: string }
  ): Promise<RoomAuthData> {
    if (options.token) {
      try {
        const payload = await verifyAccessToken(options.token);
        return {
          userId: payload.sub as string,
          displayName: (payload.displayName as string) || 'Operative',
        };
      } catch (err) {
        logger.warn({ err }, 'Colyseus onAuth failed: invalid token');
        throw new ServerError(401, 'UNAUTHORIZED: invalid token');
      }
    }

    if (process.env.NODE_ENV !== 'production' && options.userId) {
      return {
        userId: options.userId,
        displayName: options.displayName || 'Test Player',
      };
    }

    throw new ServerError(401, 'UNAUTHORIZED: missing authentication token');
  }

  override async onJoin(
    client: Client,
    options: { role?: string; isHost?: boolean },
    auth: RoomAuthData
  ) {
    const userId = auth.userId;

    // Check capacity
    if (this.state.players.size >= this.state.settings.maxPlayers && !this.state.players.has(userId)) {
      throw new ServerError(403, `ROOM_FULL: Maximum capacity of ${this.state.settings.maxPlayers} players reached.`);
    }

    // Check joinable state
    if (
      this.state.settings.lockWhenMatchStarts &&
      (this.state.status === 'ACTIVE' || this.state.status === 'COUNTDOWN') &&
      !this.state.players.has(userId)
    ) {
      throw new ServerError(403, 'MATCH_LOCKED: Match is in progress and locked against new participants.');
    }

    if (this.state.status === 'FINISHED' || this.state.status === 'CANCELLED') {
      throw new ServerError(400, 'ROOM_CLOSED: Game session has ended.');
    }

    this.clientUserMap.set(client.sessionId, userId);
    this.userClientMap.set(userId, client);

    let player = this.state.players.get(userId);

    if (player) {
      // Reconnection
      player.isConnected = true;
      player.location.freshness = LocationFreshness.LIVE;
      player.lastSeenAt = Date.now();
      this.publishNotice('PLAYER_JOINED', 'OPERATOR RECONNECTED', `${auth.displayName} restored session.`);
      this.broadcastSystemMessage(`🔄 ${auth.displayName} reconnected.`);
    } else {
      // First time join
      player = new PlayerState();
      player.id = userId;
      player.displayName = auth.displayName;
      player.isConnected = true;
      player.status = 'ACTIVE';
      player.joinedAt = Date.now();

      const isFirst = this.state.players.size === 0;
      if (isFirst || options.isHost || !this.state.hostId) {
        this.state.hostId = userId;
        player.isHost = true;
        player.role = options.role || 'HOST';
      } else {
        player.role = options.role || (this.state.players.size % 2 === 0 ? 'SEEKER' : 'RUNNER');
      }

      this.state.players.set(userId, player);

      this.publishNotice(
        'PLAYER_JOINED',
        'OPERATOR DEPLOYED',
        `${auth.displayName} entered room as ${player.role}.`
      );
      this.broadcastSystemMessage(`👋 ${auth.displayName} joined the lobby.`);
    }

    // Sync database
    try {
      await query(
        `INSERT INTO game_players (game_id, user_id, role, status, connected, last_seen_at)
         VALUES ($1, $2, $3, $4, true, NOW())
         ON CONFLICT (game_id, user_id)
         DO UPDATE SET connected = true, last_seen_at = NOW(), role = EXCLUDED.role`,
        [this.state.sessionId, userId, player.role, player.status]
      );
    } catch {}
  }

  override async onLeave(client: Client, code?: number) {
    const userId = this.clientUserMap.get(client.sessionId);
    if (!userId) return;

    this.clientUserMap.delete(client.sessionId);
    const player = this.state.players.get(userId);
    if (!player) return;

    const consented = code === CloseCode.CONSENTED || code === 1000;

    if (consented) {
      // Intentional leave
      player.isConnected = false;
      player.status = 'LEFT';
      player.location.freshness = LocationFreshness.OFFLINE;
      this.userClientMap.delete(userId);
      this.handleHostMigration(userId);
      this.publishNotice('PLAYER_LEFT', 'OPERATOR DISENGAGED', `${player.displayName} left the match.`);
      this.broadcastSystemMessage(`🚪 ${player.displayName} left.`);
    } else {
      // Unintentional / connection drop
      player.isConnected = false;
      player.location.freshness = LocationFreshness.OFFLINE;
      this.publishNotice('WARNING', 'CONNECTION LOST', `Signal lost for ${player.displayName}. Awaiting reconnect.`);

      try {
        await this.allowReconnection(client, 45); // 45s grace period
        player.isConnected = true;
        player.location.freshness = LocationFreshness.LIVE;
        this.clientUserMap.set(client.sessionId, userId);
        this.userClientMap.set(userId, client);
        this.publishNotice('INFO', 'RECONNECT SUCCESSFUL', `${player.displayName} re-established connection.`);
      } catch {
        player.isConnected = false;
        player.location.freshness = LocationFreshness.OFFLINE;
        this.userClientMap.delete(userId);
        this.handleHostMigration(userId);
        this.publishNotice('PLAYER_LEFT', 'RECONNECT TIMED OUT', `${player.displayName} removed due to timeout.`);
      }
    }

    try {
      await query(
        `UPDATE game_players SET connected = false, last_seen_at = NOW() WHERE game_id = $1 AND user_id = $2`,
        [this.state.sessionId, userId]
      );
    } catch {}
  }

  override onDispose() {
    logger.info({ roomId: this.roomId, sessionId: this.state.sessionId }, 'Authoritative RunAliveRoom disposed.');
  }

  // ── Authoritative Simulation Tick (1000ms) ──────────────────────────────────
  private onSimulationTick(_deltaTime: number) {
    const now = Date.now();

    // 1. Live Location Intelligence Ingestion & Dispatch
    if (this.state.settings.liveLocationIntelligence) {
      if (now >= this.state.nextLocationBroadcastTime) {
        this.flushBufferedLocations(now);
        this.state.nextLocationBroadcastTime = now + this.state.settings.locationRefreshIntervalSec * 1000;
      }
    }

    // 2. State Machine Transitions
    if (this.state.status === 'COUNTDOWN') {
      this.countdownSeconds--;
      if (this.countdownSeconds <= 0) {
        this.state.status = 'ACTIVE';
        this.state.startedAt = now;
        this.publishNotice('GAME_START', 'OPERATION ACTIVE', 'Survival match commenced. Safe zone active.');
        this.broadcastSystemMessage('🚨 Match has begun! Run for your lives!');
      }
    } else if (this.state.status === 'ACTIVE') {
      // Match Timer
      if (this.state.timeRemainingSec > 0) {
        this.state.timeRemainingSec--;
        if (this.state.timeRemainingSec <= 0) {
          this.evaluateTimeExpiredVictory();
        }
      }

      // Safe-zone / Danger-zone schedule & shrinking
      this.evaluateDangerZoneSchedule(now);

      // Distance & Danger Meter calculation
      this.evaluateDangerMeters(now);
    }
  }

  // ── Authoritative Location Pipeline ─────────────────────────────────────────
  private flushBufferedLocations(now: number) {
    for (const [userId, player] of this.state.players.entries()) {
      const buffered = this.bufferedLocations.get(userId);

      if (buffered) {
        player.location.latitude = buffered.latitude;
        player.location.longitude = buffered.longitude;
        player.location.accuracy = buffered.accuracy;
        player.location.heading = buffered.heading;
        player.location.speed = buffered.speed;
        player.location.timestamp = buffered.timestamp;
        player.location.lastUpdatedAt = now;

        const ageMs = now - buffered.receivedAt;
        if (!player.isConnected) {
          player.location.freshness = LocationFreshness.OFFLINE;
        } else if (ageMs <= this.state.settings.locationRefreshIntervalSec * 1000 + 4000) {
          player.location.freshness = LocationFreshness.LIVE;
        } else if (ageMs <= this.state.settings.locationRefreshIntervalSec * 2500) {
          player.location.freshness = LocationFreshness.UPDATING;
        } else {
          player.location.freshness = LocationFreshness.STALE;
        }
      } else {
        if (!player.isConnected) {
          player.location.freshness = LocationFreshness.OFFLINE;
        } else if (player.location.latitude === 0 && player.location.longitude === 0) {
          player.location.freshness = LocationFreshness.OFFLINE;
        } else {
          player.location.freshness = LocationFreshness.STALE;
        }
      }
    }
  }

  // ── Danger Meter & Proximity Engine ─────────────────────────────────────────
  private evaluateDangerMeters(now: number) {
    const seekers: PlayerState[] = [];
    const runners: PlayerState[] = [];

    for (const player of this.state.players.values()) {
      if (!player.isConnected || player.status !== 'ACTIVE') continue;
      if (player.role === 'SEEKER') seekers.push(player);
      if (player.role === 'RUNNER' || player.role === 'HIDER') runners.push(player);
    }

    if (seekers.length === 0 || runners.length === 0) return;

    for (const runner of runners) {
      if (runner.location.latitude === 0 && runner.location.longitude === 0) continue;

      let minDistance = 99999;
      let nearestSeekerId = '';

      for (const seeker of seekers) {
        if (seeker.location.latitude === 0 && seeker.location.longitude === 0) continue;

        const effDist = calculateEffectiveDistance(
          { lat: runner.location.latitude, lon: runner.location.longitude, accuracyM: runner.location.accuracy },
          { lat: seeker.location.latitude, lon: seeker.location.longitude, accuracyM: seeker.location.accuracy }
        );

        if (effDist < minDistance) {
          minDistance = effDist;
          nearestSeekerId = seeker.id;
        }
      }

      runner.danger.effectiveDistance = Math.round(minDistance);
      runner.danger.nearestOpponentId = nearestSeekerId;
      runner.danger.updatedAt = now;

      // Authoritative Band Transition
      const nextBand = computeNextDangerBand(runner.danger.band as DangerBand, minDistance);
      runner.danger.band = nextBand;

      // Audio & Vibration frequency calculation
      if (minDistance <= 20) {
        runner.danger.pulseFrequencyHz = 8.0;
        runner.danger.vibrationPattern = 'CRITICAL';
      } else if (minDistance <= 50) {
        runner.danger.pulseFrequencyHz = 4.0;
        runner.danger.vibrationPattern = 'DANGER';
      } else if (minDistance <= 100) {
        runner.danger.pulseFrequencyHz = 2.0;
        runner.danger.vibrationPattern = 'WARNING';
      } else if (minDistance <= 200) {
        runner.danger.pulseFrequencyHz = 1.0;
        runner.danger.vibrationPattern = 'ELEVATED';
      } else {
        runner.danger.pulseFrequencyHz = 0.5;
        runner.danger.vibrationPattern = 'NONE';
      }
    }
  }

  // ── Danger Zone Shrink Schedule ─────────────────────────────────────────────
  private evaluateDangerZoneSchedule(now: number) {
    const p = this.state.perimeter;
    const elapsedSec = this.state.startedAt ? Math.floor((now - this.state.startedAt) / 1000) : 0;

    // Check if shrink schedule interval met
    if (!p.isShrinking && p.currentRadius > p.targetRadius && elapsedSec >= p.shrinkIntervalSec) {
      p.isShrinking = true;
      p.shrinkStartTime = now;
      this.publishNotice('DANGER_ZONE', 'PERIMETER COMPRESSION', 'Zone restriction triggered. Perimeter collapsing.');
      this.broadcastSystemMessage(`⚠️ Danger zone is shrinking towards ${p.targetRadius}m!`);
    }

    if (p.isShrinking) {
      const step = Math.max(1, (p.currentRadius - p.targetRadius) / (p.shrinkDurationSec || 60));
      p.currentRadius = Math.max(p.targetRadius, p.currentRadius - step);
      if (p.currentRadius <= p.targetRadius) {
        p.isShrinking = false;
        this.publishNotice('DANGER_ZONE', 'PERIMETER STABILIZED', `Safe zone restricted to ${Math.round(p.targetRadius)}m.`);
        this.broadcastSystemMessage(`🛡️ Safe-zone reached ${Math.round(p.targetRadius)}m.`);
      }
    }
  }

  // ── Match Completion ────────────────────────────────────────────────────────
  private evaluateTimeExpiredVictory() {
    let aliveRunners = 0;
    for (const player of this.state.players.values()) {
      if ((player.role === 'RUNNER' || player.role === 'HIDER') && player.status === 'ACTIVE') {
        aliveRunners++;
      }
    }

    if (aliveRunners > 0) {
      this.finishMatch('RUNNERS', 'Time expired! Runners successfully survived the perimeter.');
    } else {
      this.finishMatch('SEEKERS', 'Time expired! All runners eliminated.');
    }
  }

  private finishMatch(winner: string, reason: string) {
    this.state.status = 'FINISHED';
    this.state.winner = winner;
    this.state.winReason = reason;
    this.state.endedAt = Date.now();
    this.publishNotice('GAME_END', 'MATCH CONCLUDED', `Victor: ${winner}. ${reason}`);
    this.broadcastSystemMessage(`🏆 Match concluded: ${reason}`);

    void query(
      `UPDATE games SET status = 'FINISHED', winner = $1, ends_at = NOW() WHERE id = $2`,
      [winner, this.state.sessionId]
    ).catch(() => {});
  }

  // ── Message Handlers ────────────────────────────────────────────────────────
  private setupMessageHandlers() {
    // 1. Unified Host Match & Lobby Settings Update (Phase 4 & Phase 5)
    this.onMessage('host:update_settings', (client, data: {
      sessionName?: string;
      maxPlayers?: number;
      mapId?: string;
      durationMinutes?: number;
      totalRounds?: number;
      hiderHeadstartSeconds?: number;
      allowTeamSwitching?: boolean;
      lockWhenMatchStarts?: boolean;
      revealSeekersOnMap?: boolean;
      liveLocationIntelligence?: boolean;
      locationRefreshIntervalSec?: number;
      dangerZoneStartRadiusM?: number;
      dangerZoneFinalRadiusM?: number;
      dangerZoneShrinkScheduleSec?: number;
      centerLat?: number;
      centerLng?: number;
      radiusMeters?: number;
      shape?: string;
      rectWidth?: number;
      rectHeight?: number;
      rectRotation?: number;
      polygonPointsJson?: string;
    }) => {
      const userId = this.clientUserMap.get(client.sessionId);
      if (userId !== this.state.hostId) {
        throw new ServerError(403, 'HOST_PERMISSION_REQUIRED: Only host can modify match settings');
      }

      // Lock settings when game is active if configured
      if (this.state.status === 'ACTIVE' || this.state.status === 'COUNTDOWN') {
        throw new ServerError(400, 'SETTINGS_LOCKED: Match parameters cannot be changed during active gameplay.');
      }

      const s = this.state.settings;
      const p = this.state.perimeter;

      if (data.sessionName !== undefined) s.sessionName = data.sessionName;
      if (data.mapId !== undefined) s.mapId = data.mapId;
      if (data.maxPlayers !== undefined) {
        s.maxPlayers = Math.max(2, Math.min(50, data.maxPlayers));
        this.maxClients = s.maxPlayers;
      }
      if (data.durationMinutes !== undefined) {
        s.durationMinutes = Math.max(1, Math.min(120, data.durationMinutes));
        this.state.timeRemainingSec = s.durationMinutes * 60;
      }
      if (data.totalRounds !== undefined) s.totalRounds = Math.max(1, Math.min(5, data.totalRounds));
      if (data.hiderHeadstartSeconds !== undefined) s.hiderHeadstartSeconds = Math.max(0, data.hiderHeadstartSeconds);
      if (data.allowTeamSwitching !== undefined) s.allowTeamSwitching = data.allowTeamSwitching;
      if (data.lockWhenMatchStarts !== undefined) s.lockWhenMatchStarts = data.lockWhenMatchStarts;
      if (data.revealSeekersOnMap !== undefined) s.revealSeekersOnMap = data.revealSeekersOnMap;

      // Live Location Intelligence (Phase 6)
      if (data.liveLocationIntelligence !== undefined) {
        s.liveLocationIntelligence = data.liveLocationIntelligence;
        this.publishNotice(
          'HOST_ANNOUNCEMENT',
          'LOCATION INTELLIGENCE TOGGLED',
          `Host ${s.liveLocationIntelligence ? 'enabled' : 'disabled'} Live Location Intelligence.`
        );
      }

      if (data.locationRefreshIntervalSec !== undefined) {
        const sec = Math.max(3, Math.min(60, data.locationRefreshIntervalSec));
        s.locationRefreshIntervalSec = sec;
        if (sec <= 3) s.locationRefreshTier = 'EASY';
        else if (sec <= 10) s.locationRefreshTier = 'NORMAL';
        else if (sec <= 20) s.locationRefreshTier = 'HARD';
        else if (sec <= 30) s.locationRefreshTier = 'EXTREME';
        else s.locationRefreshTier = 'CUSTOM';

        this.publishNotice(
          'INFO',
          'REFRESH INTERVAL MODIFIED',
          `Host updated location sync interval to ${sec}s (${s.locationRefreshTier}).`
        );
      }

      // Perimeter Geometry & Danger Zone
      if (data.shape) p.shape = data.shape;
      if (data.centerLat && data.centerLng) {
        p.centerLat = data.centerLat;
        p.centerLng = data.centerLng;
      }
      if (data.radiusMeters || data.dangerZoneStartRadiusM) {
        const r = data.radiusMeters || data.dangerZoneStartRadiusM || 500;
        p.currentRadius = r;
        s.dangerZoneStartRadiusM = r;
      }
      if (data.dangerZoneFinalRadiusM) {
        p.targetRadius = data.dangerZoneFinalRadiusM;
        s.dangerZoneFinalRadiusM = data.dangerZoneFinalRadiusM;
      }
      if (data.dangerZoneShrinkScheduleSec) {
        p.shrinkIntervalSec = data.dangerZoneShrinkScheduleSec;
        s.dangerZoneShrinkScheduleSec = data.dangerZoneShrinkScheduleSec;
      }
      if (data.rectWidth) p.rectWidth = data.rectWidth;
      if (data.rectHeight) p.rectHeight = data.rectHeight;
      if (data.rectRotation !== undefined) p.rectRotation = data.rectRotation;
      if (data.polygonPointsJson) p.polygonPointsJson = data.polygonPointsJson;

      this.broadcastSystemMessage('⚙️ Host updated match settings.');
    });

    // 2. Role assignment
    this.onMessage('host:set_player_role', (client, data: { targetUserId: string; role: string }) => {
      const userId = this.clientUserMap.get(client.sessionId);
      if (userId !== this.state.hostId) {
        throw new ServerError(403, 'Only host can assign roles');
      }
      if (this.state.status === 'ACTIVE' || this.state.status === 'COUNTDOWN') {
        throw new ServerError(400, 'Cannot change roles while game is in progress');
      }

      const target = this.state.players.get(data.targetUserId);
      if (target) {
        target.role = data.role === 'SEEKER' ? 'SEEKER' : 'RUNNER';
        this.publishNotice('INFO', 'ROLE ASSIGNMENT', `${target.displayName} assigned to ${target.role}s.`);
        this.broadcastSystemMessage(`${target.displayName} reassigned to ${target.role}s.`);
      }
    });

    // 3. Match start
    this.onMessage('host:start_match', (client) => {
      const userId = this.clientUserMap.get(client.sessionId);
      if (userId !== this.state.hostId) {
        throw new ServerError(403, 'Only host can start the match');
      }

      if (this.state.status !== 'WAITING' && this.state.status !== 'LOBBY' && this.state.status !== 'PLANNING') {
        throw new ServerError(400, 'Game is already running or completed');
      }

      this.state.status = 'COUNTDOWN';
      this.countdownSeconds = 5;
      this.publishNotice('GAME_START', 'COUNTDOWN INITIATED', 'Match countdown started. Prepare for deployment.');
      this.broadcastSystemMessage('⏱️ Match starting in 5 seconds...');
    });

    // 4. Host pause & resume
    this.onMessage('host:pause_match', (client) => {
      const userId = this.clientUserMap.get(client.sessionId);
      if (userId !== this.state.hostId) return;
      if (this.state.status === 'ACTIVE') {
        this.state.status = 'PAUSED';
        this.state.pausedAt = Date.now();
        this.publishNotice('GAME_PAUSE', 'MATCH PAUSED', 'Match suspended by host.');
        this.broadcastSystemMessage('⏸️ Match paused by host.');
      }
    });

    this.onMessage('host:resume_match', (client) => {
      const userId = this.clientUserMap.get(client.sessionId);
      if (userId !== this.state.hostId) return;
      if (this.state.status === 'PAUSED') {
        this.state.status = 'ACTIVE';
        if (this.state.pausedAt) {
          const pausedDurationSec = Math.floor((Date.now() - this.state.pausedAt) / 1000);
          this.state.totalPausedSec += pausedDurationSec;
          this.state.pausedAt = 0;
        }
        this.publishNotice('GAME_RESUME', 'MATCH RESUMED', 'Match operations resumed.');
        this.broadcastSystemMessage('▶️ Match resumed.');
      }
    });

    // 5. Host end match
    this.onMessage('host:end_match', (client) => {
      const userId = this.clientUserMap.get(client.sessionId);
      if (userId !== this.state.hostId) return;
      this.finishMatch('DRAW', 'Match terminated early by host command.');
    });

    // 6. Ready toggle
    this.onMessage('player:ready', (client, data: { ready?: boolean }) => {
      const userId = this.clientUserMap.get(client.sessionId);
      if (!userId) return;
      const player = this.state.players.get(userId);
      if (player) {
        player.isReady = data?.ready !== undefined ? data.ready : !player.isReady;
      }
    });

    // 7. Player movement & location update (Phase 7)
    this.onMessage('player:location_update', (client, data: {
      latitude: number;
      longitude: number;
      accuracy?: number;
      heading?: number;
      speed?: number;
      timestamp?: number;
    }) => {
      const userId = this.clientUserMap.get(client.sessionId);
      if (!userId) return;

      // Validate coordinate ranges
      if (
        typeof data.latitude !== 'number' ||
        typeof data.longitude !== 'number' ||
        data.latitude < -90 ||
        data.latitude > 90 ||
        data.longitude < -180 ||
        data.longitude > 180
      ) {
        return;
      }

      this.bufferedLocations.set(userId, {
        latitude: data.latitude,
        longitude: data.longitude,
        accuracy: data.accuracy || 10,
        heading: data.heading || 0,
        speed: data.speed || 0,
        timestamp: data.timestamp || Date.now(),
        receivedAt: Date.now(),
      });

      const player = this.state.players.get(userId);
      if (player) {
        player.lastSeenAt = Date.now();
      }
    });

    // 8. Room-Specific Chat (Phase 8A)
    this.onMessage('chat:send', (client, data: { message: string; targetRole?: string }) => {
      const userId = this.clientUserMap.get(client.sessionId);
      if (!userId) return;
      const player = this.state.players.get(userId);
      if (!player) return;

      const trimmed = data.message?.trim();
      if (!trimmed) return;

      const msg = new ChatMessageState();
      msg.id = crypto.randomUUID();
      msg.senderId = userId;
      msg.senderName = player.displayName;
      msg.senderRole = player.role;
      msg.message = trimmed.slice(0, 500);
      msg.timestamp = Date.now();
      msg.targetRole = data.targetRole || 'ALL';

      this.state.messages.push(msg);
      if (this.state.messages.length > 50) {
        this.state.messages.shift();
      }

      void (async () => {
        try {
          const actualPartyId = await resolvePartyId(this.state.sessionId);
          const chatPayload = {
            id: msg.id,
            partyId: actualPartyId,
            matchId: this.state.sessionId,
            senderUserId: userId,
            senderDisplayName: player.displayName,
            senderRole: player.role,
            message: msg.message,
            createdAt: new Date(msg.timestamp).toISOString(),
          };
          emitToParty(actualPartyId, SocketEvent.PARTY_CHAT_MESSAGE, chatPayload);
          emitToParty(this.state.sessionId, SocketEvent.PARTY_CHAT_MESSAGE, chatPayload);
          emitToGame(this.state.sessionId, SocketEvent.PARTY_CHAT_MESSAGE, chatPayload);

          await query(
            `INSERT INTO party_chat_messages (id, party_id, match_id, sender_user_id, message, created_at)
             VALUES ($1, $2, $3, $4, $5, NOW())`,
            [msg.id, actualPartyId, this.state.sessionId, userId, msg.message]
          );
        } catch {}
      })();
    });

    // 9. Host announcement / Notice Board posting (Phase 8B)
    this.onMessage('host:announcement', (client, data: { title: string; body: string }) => {
      const userId = this.clientUserMap.get(client.sessionId);
      if (!userId || userId !== this.state.hostId) return;

      this.publishNotice('HOST_ANNOUNCEMENT', data.title || 'HOST NOTICE', data.body);

      const msg = new ChatMessageState();
      msg.id = crypto.randomUUID();
      msg.senderId = userId;
      msg.senderName = 'HOST ANNOUNCEMENT';
      msg.senderRole = 'HOST';
      msg.message = `${data.title ? data.title + ': ' : ''}${data.body}`;
      msg.timestamp = Date.now();
      msg.isAnnouncement = true;

      this.state.messages.push(msg);

      void (async () => {
        try {
          const actualPartyId = await resolvePartyId(this.state.sessionId);
          const annPayload = {
            id: msg.id,
            partyId: actualPartyId,
            matchId: this.state.sessionId,
            message: msg.message,
            type: 'HOST',
            createdAt: new Date(msg.timestamp).toISOString(),
          };
          emitToParty(actualPartyId, SocketEvent.PARTY_ANNOUNCEMENT, annPayload);
          emitToParty(this.state.sessionId, SocketEvent.PARTY_ANNOUNCEMENT, annPayload);
          emitToGame(this.state.sessionId, SocketEvent.PARTY_ANNOUNCEMENT, annPayload);
        } catch {}
      })();
    });

    // 10. Catch Claim Verification (Phase 10)
    this.onMessage('catch:claim', (client, data: { targetRunnerId: string }) => {
      const seekerId = this.clientUserMap.get(client.sessionId);
      if (!seekerId) return;
      const seeker = this.state.players.get(seekerId);
      const runner = this.state.players.get(data.targetRunnerId);

      if (!seeker || !runner || seeker.role !== 'SEEKER' || runner.status !== 'ACTIVE') {
        return;
      }

      const dist = haversineDistanceM(
        seeker.location.latitude,
        seeker.location.longitude,
        runner.location.latitude,
        runner.location.longitude
      );

      const threshold = this.state.settings.catchProximityMeters || 15;
      if (dist <= threshold) {
        runner.status = 'CAUGHT';
        runner.danger.band = DangerBand.CAUGHT;

        this.publishNotice(
          'CATCH',
          'OPERATOR INTERCEPTED',
          `${runner.displayName} was caught by ${seeker.displayName} (${dist}m proximity).`
        );
        this.broadcastSystemMessage(`🎯 ${runner.displayName} was caught by ${seeker.displayName}!`);

        let remainingRunners = 0;
        for (const p of this.state.players.values()) {
          if ((p.role === 'RUNNER' || p.role === 'HIDER') && p.status === 'ACTIVE') {
            remainingRunners++;
          }
        }

        if (remainingRunners === 0) {
          this.finishMatch('SEEKERS', 'All runners have been caught!');
        }
      }
    });
  }

  // ── Authoritative Notice Board Publisher (Phase 8B) ─────────────────────────
  public publishNotice(type: string, title: string, body: string) {
    const notice = new NoticeBoardEventState();
    notice.id = crypto.randomUUID();
    notice.type = type;
    notice.title = title;
    notice.body = body;
    notice.timestamp = Date.now();

    this.state.notices.push(notice);
    if (this.state.notices.length > 50) {
      this.state.notices.shift();
    }
  }

  private broadcastSystemMessage(text: string) {
    const msg = new ChatMessageState();
    msg.id = crypto.randomUUID();
    msg.senderId = 'SYSTEM';
    msg.senderName = 'RunAlive Command';
    msg.senderRole = 'SYSTEM';
    msg.message = text;
    msg.timestamp = Date.now();
    msg.isSystem = true;

    this.state.messages.push(msg);
    if (this.state.messages.length > 50) {
      this.state.messages.shift();
    }
  }

  private handleHostMigration(leavingUserId: string) {
    if (this.state.hostId === leavingUserId) {
      for (const player of this.state.players.values()) {
        if (player.isConnected && player.id !== leavingUserId) {
          this.state.hostId = player.id;
          player.isHost = true;
          this.publishNotice('HOST_ANNOUNCEMENT', 'COMMAND HANDOFF', `${player.displayName} is now Host.`);
          this.broadcastSystemMessage(`👑 ${player.displayName} is now the host.`);
          break;
        }
      }
    }
  }

  private generateJoinCode(): string {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = 'RUN-';
    const bytes = crypto.randomBytes(5);
    for (let i = 0; i < 5; i++) {
      code += chars.charAt(bytes[i]! % chars.length);
    }
    return code;
  }
}
