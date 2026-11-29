// apps/server/src/modules/parties/parties.router.ts
// Express router for Party Lifecycle, Waiting Lobby, Live Chat, and Announcements.

import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { requireAuth } from '../auth/auth.middleware.js';
import * as partiesService from './parties.service.js';
import { PlayerRole } from '@runalive/shared';

export const partiesRouter = Router();

partiesRouter.use(requireAuth);

const asyncHandler =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };

const CreatePartySchema = z.object({
  maxMembers: z.number().int().min(2).max(50).optional(),
  lockWhenMatchStarts: z.boolean().optional(),
  revealSeekersOnMap: z.boolean().optional(),
  settings: z.record(z.any()).optional(),
});

const JoinPartySchema = z.object({
  partyCode: z.string().min(1).max(20),
});

const UpdateSettingsSchema = z.object({
  lockWhenMatchStarts: z.boolean().optional(),
  revealSeekersOnMap: z.boolean().optional(),
  customSettings: z.record(z.any()).optional(),
});

const SetReadySchema = z.object({
  isReady: z.boolean(),
});

const SetRoleSchema = z.object({
  role: z.enum([
    PlayerRole.HOST,
    PlayerRole.SEEKER,
    PlayerRole.RUNNER,
  ]),
});

const StartMatchSchema = z.object({
  name: z.string().optional(),
  boundaryCenterLat: z.number().optional(),
  boundaryCenterLng: z.number().optional(),
  boundaryRadiusMeters: z.number().optional(),
  boundaryShape: z.enum(['CIRCLE', 'RECTANGLE', 'POLYGON']).optional(),
  rectWidthMeters: z.number().optional(),
  rectHeightMeters: z.number().optional(),
  rectRotationDeg: z.number().optional(),
  polygonPoints: z.array(z.tuple([z.number(), z.number()])).optional(),
  totalRounds: z.number().int().min(1).max(10).optional(),
  roundDurationMinutes: z.number().int().min(1).max(60).optional(),
});

const PostChatSchema = z.object({
  message: z.string().min(1).max(500),
  matchId: z.string().uuid().optional(),
});

const PostAnnouncementSchema = z.object({
  message: z.string().min(1).max(500),
  type: z.enum(['SYSTEM', 'HOST', 'EVENT', 'WARNING', 'ELIMINATION']).optional(),
  metadata: z.record(z.any()).optional(),
  matchId: z.string().uuid().optional(),
});

// ── Endpoints ─────────────────────────────────────────────────────────────

// In-memory fallback mock parties store for seamless multi-device dev synchronization when DB is offline
interface MockMember {
  userId: string;
  displayName: string;
  avatarUrl: string | null;
  role: PlayerRole;
  isReady: boolean;
  isConnected: boolean;
  joinedAt: string;
}

interface MockParty {
  id: string;
  partyCode: string;
  leaderUserId: string;
  status: string;
  maxMembers: number;
  lockWhenMatchStarts: boolean;
  revealSeekersOnMap: boolean;
  activeMatchId: string | null;
  createdAt: string;
  members: MockMember[];
  settings: Record<string, any>;
}

const mockParties = new Map<string, MockParty>();
const mockCodeToPartyId = new Map<string, string>();

function getMockParty(idOrCode: string): MockParty | undefined {
  if (mockParties.has(idOrCode)) return mockParties.get(idOrCode);
  const pid = mockCodeToPartyId.get(idOrCode.toUpperCase());
  return pid ? mockParties.get(pid) : undefined;
}

// Host / Create party
partiesRouter.post(
  '/',
  asyncHandler(async (req: Request, res: Response) => {
    const input = CreatePartySchema.parse(req.body);
    try {
      const party = await partiesService.createParty(req.user!.id, input);
      res.status(201).json({ party });
    } catch (err: any) {
      if (err?.code === 'ECONNREFUSED' || err?.message?.includes('ECONNREFUSED')) {
        const partyId = `party-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
        let code = '';
        const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];

        const hostMember: MockMember = {
          userId: req.user!.id,
          displayName: req.user!.displayName || 'Host',
          avatarUrl: null,
          role: PlayerRole.HOST,
          isReady: true,
          isConnected: true,
          joinedAt: new Date().toISOString(),
        };

        const newParty: MockParty = {
          id: partyId,
          partyCode: code,
          leaderUserId: req.user!.id,
          status: 'OPEN',
          maxMembers: input.maxMembers ?? 16,
          lockWhenMatchStarts: input.lockWhenMatchStarts ?? false,
          revealSeekersOnMap: input.revealSeekersOnMap ?? true,
          activeMatchId: null,
          createdAt: new Date().toISOString(),
          members: [hostMember],
          settings: input.settings ?? {},
        };

        mockParties.set(partyId, newParty);
        mockCodeToPartyId.set(code, partyId);
        res.status(201).json({ party: newParty });
        return;
      }
      throw err;
    }
  })
);

// Join party with code
partiesRouter.post(
  '/join',
  asyncHandler(async (req: Request, res: Response) => {
    const input = JoinPartySchema.parse(req.body);
    try {
      const party = await partiesService.joinParty(req.user!.id, input);
      res.status(200).json({ party });
    } catch (err: any) {
      if (err?.code === 'ECONNREFUSED' || err?.message?.includes('ECONNREFUSED')) {
        const party = getMockParty(input.partyCode);
        if (!party) {
          res.status(404).json({ error: { code: 'PARTY_NOT_FOUND', message: 'Party code not found' } });
          return;
        }

        const existingIdx = party.members.findIndex((m) => m.userId === req.user!.id);
        const memberObj: MockMember = {
          userId: req.user!.id,
          displayName: req.user!.displayName || `Agent-${req.user!.id.slice(0, 4)}`,
          avatarUrl: null,
          role: PlayerRole.RUNNER,
          isReady: false,
          isConnected: true,
          joinedAt: new Date().toISOString(),
        };

        if (existingIdx >= 0) {
          party.members[existingIdx] = memberObj;
        } else {
          party.members.push(memberObj);
        }

        // Broadcast to all devices in party room
        try {
          const { emitToParty } = await import('../../realtime/socket.server.js');
          emitToParty(party.id, 'party:updated', { party });
          emitToParty(party.id, 'party:member_joined', { partyId: party.id, member: memberObj });
        } catch {}

        res.status(200).json({ party });
        return;
      }
      throw err;
    }
  })
);

// Get party by code
partiesRouter.get(
  '/code/:code',
  asyncHandler(async (req: Request, res: Response) => {
    const code = req.params.code;
    try {
      const party = await partiesService.getPartyByCode(code as string);
      res.status(200).json({ party });
    } catch (err: any) {
      if (err?.code === 'ECONNREFUSED' || err?.message?.includes('ECONNREFUSED')) {
        const party = getMockParty(code as string);
        if (party) {
          res.status(200).json({ party });
          return;
        }
      }
      throw err;
    }
  })
);

// Get party by id
partiesRouter.get(
  '/:id',
  asyncHandler(async (req: Request, res: Response) => {
    const partyId = req.params.id as string;
    try {
      const party = await partiesService.getPartyById(partyId);
      res.status(200).json({ party });
    } catch (err: any) {
      if (err?.code === 'ECONNREFUSED' || err?.message?.includes('ECONNREFUSED')) {
        const party = getMockParty(partyId);
        if (party) {
          res.status(200).json({ party });
          return;
        }
      }
      throw err;
    }
  })
);

// Leave party
partiesRouter.post(
  '/:id/leave',
  asyncHandler(async (req: Request, res: Response) => {
    const partyId = req.params.id as string;
    try {
      const result = await partiesService.leaveParty(req.user!.id, partyId);
      res.status(200).json(result);
    } catch (err: any) {
      if (err?.code === 'ECONNREFUSED' || err?.message?.includes('ECONNREFUSED')) {
        const party = getMockParty(partyId);
        if (party) {
          party.members = party.members.filter((m) => m.userId !== req.user!.id);
          try {
            const { emitToParty } = await import('../../realtime/socket.server.js');
            emitToParty(party.id, 'party:updated', { party });
            emitToParty(party.id, 'party:member_left', { partyId: party.id, userId: req.user!.id });
          } catch {}
        }
        res.status(200).json({ success: true });
        return;
      }
      throw err;
    }
  })
);

// Toggle ready
partiesRouter.post(
  '/:id/ready',
  asyncHandler(async (req: Request, res: Response) => {
    const partyId = req.params.id as string;
    const { isReady } = SetReadySchema.parse(req.body);
    try {
      const party = await partiesService.setMemberReady(partyId, req.user!.id, isReady);
      res.status(200).json({ party });
    } catch (err: any) {
      if (err?.code === 'ECONNREFUSED' || err?.message?.includes('ECONNREFUSED')) {
        const party = getMockParty(partyId);
        if (party) {
          const m = party.members.find((x) => x.userId === req.user!.id);
          if (m) m.isReady = isReady;
          try {
            const { emitToParty } = await import('../../realtime/socket.server.js');
            emitToParty(party.id, 'party:updated', { party });
          } catch {}
          res.status(200).json({ party });
          return;
        }
      }
      throw err;
    }
  })
);

// Assign role
partiesRouter.patch(
  '/:id/members/:userId',
  asyncHandler(async (req: Request, res: Response) => {
    const partyId = req.params.id as string;
    const targetUserId = req.params.userId as string;
    const { role } = SetRoleSchema.parse(req.body);
    try {
      const party = await partiesService.setMemberRole(partyId, req.user!.id, targetUserId, role as PlayerRole);
      res.status(200).json({ party });
    } catch (err: any) {
      if (err?.code === 'ECONNREFUSED' || err?.message?.includes('ECONNREFUSED')) {
        const party = getMockParty(partyId);
        if (party) {
          const m = party.members.find((x) => x.userId === targetUserId);
          if (m) m.role = role as PlayerRole;
          try {
            const { emitToParty } = await import('../../realtime/socket.server.js');
            emitToParty(party.id, 'party:updated', { party });
          } catch {}
          res.status(200).json({ party });
          return;
        }
      }
      throw err;
    }
  })
);
  asyncHandler(async (req: Request, res: Response) => {
    const partyId = req.params.id as string;
    const targetUserId = req.params.userId as string;
    const { role } = SetRoleSchema.parse(req.body);
    const party = await partiesService.setMemberRole(partyId, req.user!.id, targetUserId, role as PlayerRole);
    res.status(200).json({ party });
  })
);

// Kick member
partiesRouter.delete(
  '/:id/members/:userId',
  asyncHandler(async (req: Request, res: Response) => {
    const partyId = req.params.id as string;
    const targetUserId = req.params.userId as string;
    const party = await partiesService.kickMember(partyId, req.user!.id, targetUserId);
    res.status(200).json({ party });
  })
);

// Update party settings
partiesRouter.patch(
  '/:id/settings',
  asyncHandler(async (req: Request, res: Response) => {
    const partyId = req.params.id as string;
    const settings = UpdateSettingsSchema.parse(req.body);
    const party = await partiesService.updatePartySettings(partyId, req.user!.id, settings);
    res.status(200).json({ party });
  })
);

// Start match from party (freezes membership snapshot into match session)
partiesRouter.post(
  '/:id/start-match',
  asyncHandler(async (req: Request, res: Response) => {
    const partyId = req.params.id as string;
    const config = StartMatchSchema.parse(req.body);
    const match = await partiesService.startMatchFromParty(partyId, req.user!.id, config);
    res.status(200).json({ match });
  })
);

// In-memory fallback chat store when DB is offline
const mockChatMessages: Record<string, any[]> = {};
const mockAnnouncements: Record<string, any[]> = {};

// Get chat history
partiesRouter.get(
  '/:id/chat',
  asyncHandler(async (req: Request, res: Response) => {
    const partyId = req.params.id as string;
    const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 50;
    try {
      const messages = await partiesService.getChatHistory(partyId, limit);
      res.status(200).json({ messages });
    } catch (err: any) {
      if (err?.code === 'ECONNREFUSED' || err?.message?.includes('ECONNREFUSED') || !mockChatMessages[partyId]) {
        res.status(200).json({ messages: mockChatMessages[partyId] || [] });
        return;
      }
      throw err;
    }
  })
);

// Post chat message
partiesRouter.post(
  '/:id/chat',
  asyncHandler(async (req: Request, res: Response) => {
    const partyId = req.params.id as string;
    const { message, matchId } = PostChatSchema.parse(req.body);
    try {
      const chat = await partiesService.postChatMessage(partyId, req.user!.id, message, matchId);
      res.status(201).json({ chat });
    } catch (err: any) {
      if (err?.code === 'ECONNREFUSED' || err?.message?.includes('ECONNREFUSED') || err?.code === '23503') {
        const fallbackMsg = {
          id: `msg-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          partyId,
          matchId: matchId || partyId,
          senderUserId: req.user!.id,
          senderDisplayName: (req.user as any)?.displayName || 'Squad Member',
          senderAvatarUrl: null,
          senderRole: (req.user as any)?.role || 'RUNNER',
          message: message.trim(),
          createdAt: new Date().toISOString(),
        };
        if (!mockChatMessages[partyId]) mockChatMessages[partyId] = [];
        mockChatMessages[partyId].push(fallbackMsg);
        
        // Broadcast via socket
        try {
          const { emitToParty, emitToGame } = await import('../../realtime/socket.server.js');
          emitToParty(partyId, 'party:chat_message', fallbackMsg);
          emitToParty(partyId, 'party:chat', fallbackMsg);
          if (matchId) emitToGame(matchId, 'party:chat_message', fallbackMsg);
        } catch {}

        res.status(201).json({ chat: fallbackMsg });
        return;
      }
      throw err;
    }
  })
);

// Get announcements
partiesRouter.get(
  '/:id/announcements',
  asyncHandler(async (req: Request, res: Response) => {
    const partyId = req.params.id as string;
    const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 50;
    try {
      const announcements = await partiesService.getAnnouncements(partyId, limit);
      res.status(200).json({ announcements });
    } catch (err: any) {
      if (err?.code === 'ECONNREFUSED' || err?.message?.includes('ECONNREFUSED')) {
        res.status(200).json({ announcements: mockAnnouncements[partyId] || [] });
        return;
      }
      throw err;
    }
  })
);

// Post announcement (host or system)
partiesRouter.post(
  '/:id/announcements',
  asyncHandler(async (req: Request, res: Response) => {
    const partyId = req.params.id as string;
    const { message, type, metadata, matchId } = PostAnnouncementSchema.parse(req.body);
    try {
      const announcement = await partiesService.postAnnouncement(
        partyId,
        req.user!.id,
        message,
        type || 'HOST',
        metadata || {},
        matchId
      );
      res.status(201).json({ announcement });
    } catch (err: any) {
      if (err?.code === 'ECONNREFUSED' || err?.message?.includes('ECONNREFUSED') || err?.code === '23503') {
        const fallbackAnnounce = {
          id: `ann-${Date.now()}`,
          partyId,
          matchId: matchId || partyId,
          authorUserId: req.user!.id,
          authorDisplayName: (req.user as any)?.displayName || 'Host',
          authorAvatarUrl: null,
          type: type || 'HOST',
          message: message.trim(),
          metadata: metadata || {},
          createdAt: new Date().toISOString(),
        };
        if (!mockAnnouncements[partyId]) mockAnnouncements[partyId] = [];
        mockAnnouncements[partyId].push(fallbackAnnounce);
        res.status(201).json({ announcement: fallbackAnnounce });
        return;
      }
      throw err;
    }
  })
);
