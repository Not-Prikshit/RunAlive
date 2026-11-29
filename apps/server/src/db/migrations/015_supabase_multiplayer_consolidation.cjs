/* eslint-disable */
// Migration: 015_supabase_multiplayer_consolidation
// Consolidates rooms, room_settings, room_members, and match_events for authoritative Supabase multiplayer

exports.up = async (pgm) => {
  // ── 1. Create rooms table if not exists, or adapt existing games/parties ───────
  pgm.createTable('rooms', {
    id: {
      type: 'uuid',
      primaryKey: true,
      default: pgm.func('gen_random_uuid()'),
    },
    room_code: {
      type: 'varchar(10)',
      notNull: true,
      unique: true,
    },
    host_id: {
      type: 'uuid',
      notNull: true,
      references: 'users(id)',
      onDelete: 'CASCADE',
    },
    status: {
      type: 'varchar(20)',
      notNull: true,
      default: "'WAITING'",
      check: "status IN ('WAITING', 'PLANNING', 'COUNTDOWN', 'PLAYING', 'PAUSED', 'FINISHED', 'CLOSED')",
    },
    max_players: {
      type: 'int',
      notNull: true,
      default: 16,
      check: 'max_players BETWEEN 2 AND 50',
    },
    created_at: {
      type: 'timestamptz',
      notNull: true,
      default: pgm.func('NOW()'),
    },
    started_at: {
      type: 'timestamptz',
    },
    ended_at: {
      type: 'timestamptz',
    },
    expires_at: {
      type: 'timestamptz',
      notNull: true,
      default: pgm.func("NOW() + INTERVAL '12 hours'"),
    },
  });

  pgm.createIndex('rooms', 'room_code');
  pgm.createIndex('rooms', 'host_id');
  pgm.createIndex('rooms', 'status');

  // ── 2. Create room_settings table ─────────────────────────────────────────────
  pgm.createTable('room_settings', {
    id: {
      type: 'uuid',
      primaryKey: true,
      default: pgm.func('gen_random_uuid()'),
    },
    room_id: {
      type: 'uuid',
      notNull: true,
      unique: true,
      references: 'rooms(id)',
      onDelete: 'CASCADE',
    },
    settings: {
      type: 'jsonb',
      notNull: true,
      default: '{}',
    },
    version: {
      type: 'int',
      notNull: true,
      default: 1,
    },
    updated_by: {
      type: 'uuid',
      references: 'users(id)',
      onDelete: 'SET NULL',
    },
    updated_at: {
      type: 'timestamptz',
      notNull: true,
      default: pgm.func('NOW()'),
    },
  });

  pgm.createIndex('room_settings', 'room_id');

  // ── 3. Create room_members table ──────────────────────────────────────────────
  pgm.createTable('room_members', {
    id: {
      type: 'uuid',
      primaryKey: true,
      default: pgm.func('gen_random_uuid()'),
    },
    room_id: {
      type: 'uuid',
      notNull: true,
      references: 'rooms(id)',
      onDelete: 'CASCADE',
    },
    user_id: {
      type: 'uuid',
      notNull: true,
      references: 'users(id)',
      onDelete: 'CASCADE',
    },
    role: {
      type: 'varchar(20)',
      notNull: true,
      default: "'RUNNER'",
      check: "role IN ('RUNNER', 'SEEKER', 'HOST')",
    },
    membership_status: {
      type: 'varchar(20)',
      notNull: true,
      default: "'ACTIVE'",
      check: "membership_status IN ('ACTIVE', 'DISCONNECTED', 'LEFT', 'ELIMINATED')",
    },
    is_ready: {
      type: 'boolean',
      notNull: true,
      default: false,
    },
    joined_at: {
      type: 'timestamptz',
      notNull: true,
      default: pgm.func('NOW()'),
    },
    left_at: {
      type: 'timestamptz',
    },
    last_seen_at: {
      type: 'timestamptz',
      notNull: true,
      default: pgm.func('NOW()'),
    },
  });

  pgm.createIndex('room_members', ['room_id', 'user_id']);
  // Partial unique index preventing duplicate active/disconnected memberships in the same room
  pgm.sql(`
    CREATE UNIQUE INDEX idx_room_members_active_user 
    ON room_members(room_id, user_id) 
    WHERE membership_status IN ('ACTIVE', 'DISCONNECTED');
  `);

  // ── 4. Create match_events table ──────────────────────────────────────────────
  pgm.createTable('match_events', {
    id: {
      type: 'uuid',
      primaryKey: true,
      default: pgm.func('gen_random_uuid()'),
    },
    room_id: {
      type: 'uuid',
      notNull: true,
      references: 'rooms(id)',
      onDelete: 'CASCADE',
    },
    actor_id: {
      type: 'uuid',
      references: 'users(id)',
      onDelete: 'SET NULL',
    },
    event_type: {
      type: 'varchar(50)',
      notNull: true,
    },
    event_data: {
      type: 'jsonb',
      notNull: true,
      default: '{}',
    },
    created_at: {
      type: 'timestamptz',
      notNull: true,
      default: pgm.func('NOW()'),
    },
  });

  pgm.createIndex('match_events', ['room_id', 'created_at']);
};

exports.down = async (pgm) => {
  pgm.dropTable('match_events');
  pgm.dropTable('room_members');
  pgm.dropTable('room_settings');
  pgm.dropTable('rooms');
};
