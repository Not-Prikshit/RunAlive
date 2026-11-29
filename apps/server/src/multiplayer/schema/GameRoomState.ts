// apps/server/src/multiplayer/schema/GameRoomState.ts
import { Schema, type, MapSchema, ArraySchema } from '@colyseus/schema';

export class PlayerLocationState extends Schema {
  @type('number') latitude: number = 0;
  @type('number') longitude: number = 0;
  @type('number') accuracy: number = 0;
  @type('number') heading: number = 0;
  @type('number') speed: number = 0;
  @type('number') timestamp: number = 0;
  @type('string') freshness: string = 'OFFLINE'; // LIVE | UPDATING | STALE | OFFLINE
  @type('number') lastUpdatedAt: number = 0;
}

export class DangerState extends Schema {
  @type('string') band: string = 'SAFE'; // SAFE | ELEVATED | WARNING | DANGER | CRITICAL | CAUGHT
  @type('number') effectiveDistance: number = 9999;
  @type('string') nearestOpponentId: string = '';
  @type('number') pulseFrequencyHz: number = 0.5;
  @type('string') vibrationPattern: string = 'NONE';
  @type('number') updatedAt: number = 0;
}

export class PerimeterState extends Schema {
  @type('string') shape: string = 'CIRCLE'; // CIRCLE | RECTANGLE | POLYGON
  @type('number') centerLat: number = 28.4595;
  @type('number') centerLng: number = 77.5135;
  @type('number') currentRadius: number = 500;
  @type('number') targetRadius: number = 500;
  @type('number') rectWidth: number = 600;
  @type('number') rectHeight: number = 600;
  @type('number') rectRotation: number = 0;
  @type('number') shrinkDurationSec: number = 60;
  @type('number') shrinkStartTime: number = 0;
  @type('number') shrinkIntervalSec: number = 300;
  @type('boolean') isShrinking: boolean = false;
  @type('string') polygonPointsJson: string = '[]'; // Array of [lat, lng] JSON encoded
}

export class PlayerState extends Schema {
  @type('string') id: string = '';
  @type('string') displayName: string = '';
  @type('string') role: string = 'RUNNER'; // RUNNER (Hider) | SEEKER | HOST
  @type('string') status: string = 'ACTIVE'; // ACTIVE | CAUGHT | DISQUALIFIED | LOCATION_UNKNOWN | LEFT
  @type('boolean') isReady: boolean = false;
  @type('boolean') isConnected: boolean = true;
  @type('boolean') isHost: boolean = false;
  @type(PlayerLocationState) location: PlayerLocationState = new PlayerLocationState();
  @type(DangerState) danger: DangerState = new DangerState();
  @type('number') lastSeenAt: number = Date.now();
  @type('number') joinedAt: number = Date.now();
}

export class ChatMessageState extends Schema {
  @type('string') id: string = '';
  @type('string') senderId: string = '';
  @type('string') senderName: string = '';
  @type('string') senderRole: string = 'RUNNER';
  @type('string') message: string = '';
  @type('number') timestamp: number = Date.now();
  @type('boolean') isSystem: boolean = false;
  @type('boolean') isAnnouncement: boolean = false;
  @type('string') targetRole: string = 'ALL'; // ALL | SEEKER | RUNNER
}

export class NoticeBoardEventState extends Schema {
  @type('string') id: string = '';
  @type('string') type: string = 'INFO'; // INFO | HOST_ANNOUNCEMENT | PLAYER_JOINED | PLAYER_LEFT | GAME_START | GAME_PAUSE | GAME_RESUME | GAME_END | DANGER_ZONE | CATCH | ELIMINATION | WARNING
  @type('string') title: string = '';
  @type('string') body: string = '';
  @type('number') timestamp: number = Date.now();
}

export class MatchSettingsState extends Schema {
  @type('string') sessionName: string = 'Campus Survival Run';
  @type('number') maxPlayers: number = 16;
  @type('string') mapId: string = 'CAMPUS_MAIN'; // CAMPUS_MAIN | NORTH_QUAD | SOUTH_DORM | DOWNTOWN
  @type('number') durationMinutes: number = 15;
  @type('number') totalRounds: number = 2;
  @type('number') currentRound: number = 1;
  @type('number') hiderHeadstartSeconds: number = 60;
  @type('boolean') allowTeamSwitching: boolean = true;
  @type('boolean') lockWhenMatchStarts: boolean = true;
  @type('boolean') revealSeekersOnMap: boolean = true;
  @type('boolean') liveLocationIntelligence: boolean = true; // Phase 6 Toggle
  @type('number') locationRefreshIntervalSec: number = 10;
  @type('string') locationRefreshTier: string = 'NORMAL'; // EASY (3s) | NORMAL (10s) | HARD (20s) | EXTREME (30s) | CUSTOM
  @type('number') dangerZoneStartRadiusM: number = 500;
  @type('number') dangerZoneFinalRadiusM: number = 150;
  @type('number') dangerZoneShrinkScheduleSec: number = 180;
  @type('number') catchProximityMeters: number = 15;
}

export class GameRoomState extends Schema {
  @type('string') sessionId: string = '';
  @type('string') joinCode: string = '';
  @type('string') hostId: string = '';
  @type('string') status: string = 'LOBBY'; // WAITING / LOBBY | PLANNING | COUNTDOWN | ACTIVE | PAUSED | FINISHED | CANCELLED
  @type('number') timeRemainingSec: number = 900;
  @type('number') nextLocationBroadcastTime: number = 0;
  @type(MatchSettingsState) settings: MatchSettingsState = new MatchSettingsState();
  @type(PerimeterState) perimeter: PerimeterState = new PerimeterState();
  @type({ map: PlayerState }) players = new MapSchema<PlayerState>();
  @type([ChatMessageState]) messages = new ArraySchema<ChatMessageState>();
  @type([NoticeBoardEventState]) notices = new ArraySchema<NoticeBoardEventState>();
  @type('string') winner: string = 'NONE'; // NONE | RUNNERS | SEEKERS | DRAW
  @type('string') winReason: string = '';
  @type('number') startedAt: number = 0;
  @type('number') endedAt: number = 0;
  @type('number') pausedAt: number = 0;
  @type('number') totalPausedSec: number = 0;

  // Direct getters & setters for backward compatibility and fast access
  get locationRefreshIntervalSec(): number {
    return this.settings.locationRefreshIntervalSec;
  }
  set locationRefreshIntervalSec(val: number) {
    this.settings.locationRefreshIntervalSec = val;
  }

  get locationRefreshTier(): string {
    return this.settings.locationRefreshTier;
  }
  set locationRefreshTier(val: string) {
    this.settings.locationRefreshTier = val;
  }
}
