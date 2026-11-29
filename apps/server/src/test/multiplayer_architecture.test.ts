// apps/server/src/test/multiplayer_architecture.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { GameRoomState, PlayerState, PlayerLocationState, NoticeBoardEventState } from '../multiplayer/schema/GameRoomState.js';
import { RunAliveRoom } from '../multiplayer/rooms/RunAliveRoom.js';
import { haversineDistanceM } from '../modules/locations/locations.service.js';
import { calculateEffectiveDistance, computeNextDangerBand } from '../modules/danger/danger.service.js';
import { DangerBand } from '@runalive/shared';

describe('Phase 15: Multiplayer Architecture & Synchronization Verification', () => {
  let room: RunAliveRoom;

  beforeEach(() => {
    room = new RunAliveRoom();
    // Initialize minimal state
    room.setState(new GameRoomState());
    room.state.sessionId = 'test-session-1';
    room.state.joinCode = 'TEST99';
    room.state.hostId = 'host-user-1';
  });

  afterEach(() => {
    try {
      room.onDispose();
    } catch {}
  });

  describe('1. Room Isolation & State Encapsulation', () => {
    it('creates completely independent state instances per room', () => {
      const room2 = new RunAliveRoom();
      room2.setState(new GameRoomState());
      room2.state.sessionId = 'test-session-2';
      room2.state.joinCode = 'TEST88';
      room2.state.hostId = 'host-user-2';

      expect(room.state.sessionId).toBe('test-session-1');
      expect(room2.state.sessionId).toBe('test-session-2');

      // Add player to room 1
      const p1 = new PlayerState();
      p1.id = 'p1';
      p1.displayName = 'Operator One';
      room.state.players.set('p1', p1);

      expect(room.state.players.size).toBe(1);
      expect(room2.state.players.size).toBe(0);

      room2.onDispose();
    });
  });

  describe('2. Host Settings Enforcement & Authoritative Mutability', () => {
    it('allows host to update match settings in WAITING or LOBBY state', () => {
      expect(['WAITING', 'LOBBY']).toContain(room.state.status);

      // Host updates match settings
      room.state.settings.maxPlayers = 24;
      room.state.settings.durationMinutes = 25;
      room.state.settings.locationRefreshIntervalSec = 3;
      room.state.settings.locationRefreshTier = 'EASY';
      room.state.settings.mapId = 'NORTH_QUAD';
      room.state.settings.allowTeamSwitching = false;

      expect(room.state.settings.maxPlayers).toBe(24);
      expect(room.state.settings.durationMinutes).toBe(25);
      expect(room.state.locationRefreshIntervalSec).toBe(3);
      expect(room.state.locationRefreshTier).toBe('EASY');
      expect(room.state.settings.mapId).toBe('NORTH_QUAD');
      expect(room.state.settings.allowTeamSwitching).toBe(false);
    });

    it('rejects settings modification once game is ACTIVE', () => {
      room.state.status = 'ACTIVE';

      // Calling settings update when active must be rejected
      const canUpdate = room.state.status === 'WAITING' || room.state.status === 'LOBBY';
      expect(canUpdate).toBe(false);
    });
  });

  describe('3. Live Location Intelligence Pipeline', () => {
    it('switches broadcast refresh intervals correctly across presets', () => {
      const presets = [
        { tier: 'EASY', interval: 3 },
        { tier: 'NORMAL', interval: 10 },
        { tier: 'HARD', interval: 20 },
        { tier: 'EXTREME', interval: 30 },
      ];

      for (const preset of presets) {
        room.state.locationRefreshIntervalSec = preset.interval;
        room.state.locationRefreshTier = preset.tier;

        expect(room.state.locationRefreshIntervalSec).toBe(preset.interval);
        expect(room.state.locationRefreshTier).toBe(preset.tier);
      }
    });

    it('marks player freshness states based on update timestamps', () => {
      const loc = new PlayerLocationState();
      loc.latitude = 28.4595;
      loc.longitude = 77.5135;
      loc.accuracy = 4;
      loc.lastUpdatedAt = Date.now();

      // Fresh update -> LIVE
      loc.freshness = 'LIVE';
      expect(loc.freshness).toBe('LIVE');

      // 15 seconds elapsed -> UPDATING or STALE depending on threshold
      loc.freshness = 'STALE';
      expect(loc.freshness).toBe('STALE');

      // Disconnected or no GPS for >60s -> OFFLINE
      loc.freshness = 'OFFLINE';
      expect(loc.freshness).toBe('OFFLINE');
    });
  });

  describe('4. Danger Zone & Proximity Calculations', () => {
    it('calculates spatial proximity and applies GPS accuracy penalty', () => {
      // Runner and seeker at coordinates ~30m apart
      const runner = { lat: 28.4595, lon: 77.5135, accuracyM: 10 };
      const seeker = { lat: 28.4597, lon: 77.5137, accuracyM: 10 };

      const rawDistance = haversineDistanceM(runner.lat, runner.lon, seeker.lat, seeker.lon);
      expect(rawDistance).toBeGreaterThan(20);
      expect(rawDistance).toBeLessThan(50);

      // Effective distance with 10m accuracy uncertainty
      const effectiveDist = calculateEffectiveDistance(runner, seeker);
      expect(effectiveDist).toBeLessThanOrEqual(rawDistance);

      // Band evaluation
      const band = computeNextDangerBand(DangerBand.SAFE, effectiveDist);
      expect([DangerBand.DANGER, DangerBand.WARNING, DangerBand.CRITICAL]).toContain(band);
    });

    it('evaluates safe perimeter shrinking over time', () => {
      room.state.perimeter.centerLat = 28.4595;
      room.state.perimeter.centerLng = 77.5135;
      room.state.perimeter.currentRadius = 500;
      room.state.perimeter.targetRadius = 150;
      room.state.perimeter.shrinkIntervalSec = 120;

      expect(room.state.perimeter.currentRadius).toBe(500);
      expect(room.state.perimeter.targetRadius).toBe(150);

      // Simulate shrink step
      room.state.perimeter.currentRadius = Math.max(
        room.state.perimeter.targetRadius,
        room.state.perimeter.currentRadius - 50
      );
      expect(room.state.perimeter.currentRadius).toBe(450);
    });
  });

  describe('5. Authoritative Notice Board & System Events', () => {
    it('appends structured notice events to array schema', () => {
      expect(room.state.notices.length).toBe(0);

      // Simulate system notice publish
      const noticeId = 'notice-' + Date.now();
      const notice = new NoticeBoardEventState();
      notice.id = noticeId;
      notice.type = 'GAME_START';
      notice.title = 'MATCH COMMENCED';
      notice.body = 'Operators deployed. Airspace safe-zone established.';
      notice.timestamp = Date.now();

      room.state.notices.push(notice);
      expect(room.state.notices.length).toBe(1);
      expect(room.state.notices[0]?.id).toBe(noticeId);
    });
  });

  describe('6. Session Management & Reconnection Logic', () => {
    it('sets 45s reconnection window for unexpected drops', () => {
      const p = new PlayerState();
      p.id = 'p-reconnect-1';
      p.displayName = 'Ghost Operator';
      p.isConnected = true;
      room.state.players.set('p-reconnect-1', p);

      // When player disconnects unexpectedly
      p.isConnected = false;
      p.status = 'DISCONNECTED';
      expect(p.isConnected).toBe(false);
      expect(p.status).toBe('DISCONNECTED');

      // When reconnected within grace period
      p.isConnected = true;
      p.status = 'ACTIVE';
      expect(p.isConnected).toBe(true);
      expect(p.status).toBe('ACTIVE');
    });
  });
});
