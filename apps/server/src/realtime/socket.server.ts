// apps/server/src/realtime/socket.server.ts
// Socket.IO server setup — authentication middleware, room management

import { Server as HttpServer } from 'http';
import { Server as SocketServer, Socket } from 'socket.io';
import { config } from '../config.js';
import { logger } from '../logger.js';
import { verifyAccessToken } from '../modules/auth/auth.service.js';
import { query } from '../db/pool.js';
import { evaluateRunnerDanger } from '../modules/danger/danger.service.js';
import { resolvePartyId } from '../modules/parties/parties.service.js';

export interface AuthenticatedSocket extends Socket {
  userId: string;
  displayName: string;
}

export let io: SocketServer | undefined;

export function createSocketServer(httpServer: HttpServer): SocketServer {
  io = new SocketServer(httpServer, {
    cors: {
      origin: (origin, callback) => {
        if (!origin || config.NODE_ENV !== 'production') {
          callback(null, true);
        } else {
          const allowed = config.CORS_ORIGINS.split(',').map((o) => o.trim());
          callback(null, allowed.includes(origin));
        }
      },
      credentials: true,
    },
    pingTimeout: 20_000,
    pingInterval: 10_000,
  });

  // ── Authentication middleware ──────────────────────────────────────────────
  io.use(async (socket, next) => {
    try {
      const token = (socket.handshake.auth as { token?: string }).token;
      if (!token) {
        return next(new Error('UNAUTHORIZED: missing token'));
      }
      const payload = await verifyAccessToken(token);
      const authSocket = socket as unknown as AuthenticatedSocket;
      authSocket.userId = payload.sub as string;
      authSocket.displayName = payload.displayName as string;
      next();
    } catch {
      next(new Error('UNAUTHORIZED: invalid token'));
    }
  });

  // ── Connection handler ────────────────────────────────────────────────────
  io.on('connection', async (socket) => {
    const s = socket as unknown as AuthenticatedSocket;
    logger.debug({ userId: s.userId }, 'Socket connected');

    // Auto-join personal room
    void socket.join(`user:${s.userId}`);

    // Re-join active game rooms if player is in a game
    try {
      const { rows } = await query<{ game_id: string; role: string }>(
        `SELECT gp.game_id, gp.role
         FROM game_players gp
         JOIN games g ON g.id = gp.game_id
         WHERE gp.user_id = $1
           AND gp.status NOT IN ('LEFT', 'KICKED')
           AND g.status NOT IN ('FINISHED', 'CANCELLED')`,
        [s.userId]
      );
      for (const row of rows) {
        void socket.join(`game:${row.game_id}`);
        if (row.role === 'RUNNER') void socket.join(`game:${row.game_id}:runners`);
        if (row.role === 'SEEKER') void socket.join(`game:${row.game_id}:seekers`);
        await query(
          `UPDATE game_players SET connected = true, last_seen_at = NOW()
           WHERE user_id = $1 AND game_id = $2`,
          [s.userId, row.game_id]
        );
      }
    } catch (err) {
      logger.error({ err, userId: s.userId }, 'Error re-joining game rooms');
    }

    socket.on('disconnect', async (reason) => {
      logger.debug({ userId: s.userId, reason }, 'Socket disconnected');
      try {
        await query(
          `UPDATE game_players SET connected = false, last_seen_at = NOW()
           WHERE user_id = $1
             AND status NOT IN ('LEFT', 'KICKED')`,
          [s.userId]
        );
        await query(
          `UPDATE party_members SET is_connected = false
           WHERE user_id = $1 AND left_at IS NULL`,
          [s.userId]
        );
      } catch (err) {
        logger.error({ err }, 'Error updating disconnect status');
      }
    });

    // party:join handler
    socket.on('party:join', async (payload: { partyId: string }, ack) => {
      try {
        const partyId = payload?.partyId;
        if (!partyId) return;
        void socket.join(`party:${partyId}`);
        const actualPartyId = await resolvePartyId(partyId);
        if (actualPartyId !== partyId) {
          void socket.join(`party:${actualPartyId}`);
        }
        await query(
          `UPDATE party_members SET is_connected = true WHERE user_id = $1 AND party_id = $2`,
          [s.userId, actualPartyId]
        );
        typeof ack === 'function' && ack({ ok: true });
      } catch (err) {
        logger.error({ err, userId: s.userId }, 'Error in party:join');
        typeof ack === 'function' && ack({ ok: false });
      }
    });

    // party:leave handler
    socket.on('party:leave', async (payload: { partyId: string }) => {
      try {
        if (payload?.partyId) {
          void socket.leave(`party:${payload.partyId}`);
          const actualPartyId = await resolvePartyId(payload.partyId);
          if (actualPartyId !== payload.partyId) {
            void socket.leave(`party:${actualPartyId}`);
          }
        }
      } catch {}
    });

    // game:join handler
    socket.on('game:join', async (payload: { gameId: string }, ack) => {
      try {
        const gameId = payload?.gameId;
        if (!gameId) return;
        void socket.join(`game:${gameId}`);
        void socket.join(`party:${gameId}`);
        const actualPartyId = await resolvePartyId(gameId);
        if (actualPartyId !== gameId) {
          void socket.join(`party:${actualPartyId}`);
        }

        const { rows } = await query<{ role: string }>(
          `SELECT role FROM game_players WHERE user_id = $1 AND game_id = $2`,
          [s.userId, gameId]
        );
        if (rows[0]?.role === 'RUNNER') {
          void socket.join(`game:${gameId}:runners`);
          void evaluateRunnerDanger(gameId, s.userId).catch(() => {});
        }
        if (rows[0]?.role === 'SEEKER') void socket.join(`game:${gameId}:seekers`);

        await query(
          `UPDATE game_players SET connected = true, last_seen_at = NOW() WHERE user_id = $1 AND game_id = $2`,
          [s.userId, gameId]
        );
        typeof ack === 'function' && ack({ ok: true, role: rows[0]?.role });
      } catch (err) {
        logger.error({ err, userId: s.userId }, 'Error in game:join');
        typeof ack === 'function' && ack({ ok: false });
      }
    });

    // party:chat direct socket relay
    socket.on('party:chat', async (payload: { partyId: string; matchId?: string; message: string }) => {
      try {
        const partyId = payload?.partyId;
        const clean = payload?.message?.trim();
        if (!partyId || !clean) return;

        const { postChatMessage } = await import('../modules/parties/parties.service.js');
        await postChatMessage(partyId, s.userId, clean, payload.matchId);
      } catch (err) {
        logger.error({ err, userId: s.userId }, 'Error in party:chat socket handler');
      }
    });

    // party:announce direct socket relay
    socket.on('party:announce', async (payload: { partyId: string; matchId?: string; message: string; type?: any }) => {
      try {
        const partyId = payload?.partyId;
        const clean = payload?.message?.trim();
        if (!partyId || !clean) return;

        const { postAnnouncement } = await import('../modules/parties/parties.service.js');
        await postAnnouncement(partyId, s.userId, clean, payload.type || 'HOST', {}, payload.matchId);
      } catch (err) {
        logger.error({ err, userId: s.userId }, 'Error in party:announce socket handler');
      }
    });

    // game:sync handler
    socket.on('game:sync', async (_payload: { knownStateVersion: number; gameId: string }, ack) => {
      try {
        typeof ack === 'function' && ack({ ok: true });
      } catch {
        typeof ack === 'function' && ack({ ok: false, error: { code: 'SYNC_ERROR', message: 'Sync failed' } });
      }
    });
  });

  return io;
}

export function emitToParty<T>(partyId: string, event: string, data: T): void {
  if (io) {
    io.to(`party:${partyId}`).emit(event, data);
  }
}

export function emitToGame<T>(gameId: string, event: string, data: T): void {
  if (io) {
    io.to(`game:${gameId}`).emit(event, data);
  }
}

export function emitToRunners<T>(gameId: string, event: string, data: T): void {
  if (io) {
    io.to(`game:${gameId}:runners`).emit(event, data);
  }
}

export function emitToSeekers<T>(gameId: string, event: string, data: T): void {
  if (io) {
    io.to(`game:${gameId}:seekers`).emit(event, data);
  }
}

export function emitToUser<T>(userId: string, event: string, data: T): void {
  if (io) {
    io.to(`user:${userId}`).emit(event, data);
  }
}
