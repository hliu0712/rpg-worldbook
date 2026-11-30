import { sql } from "drizzle-orm";
import { uniqueIndex, index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const worldbookLibraries = sqliteTable("worldbook_libraries", {
  ownerId: text("owner_id").primaryKey().notNull(),
  libraryJson: text("library_json").notNull(),
  revision: integer("revision").notNull().default(1),
  updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});

// The legacy row remains available for recovery. New writes live in independently
// compressed, bounded parts so a long-running world cannot outgrow a D1 row.
export const worldbookHeads = sqliteTable("worldbook_heads", {
  ownerId: text("owner_id").primaryKey().notNull(),
  worldIds: text("world_ids").notNull(),
  sessionIds: text("session_ids").notNull(),
  activeWorldId: text("active_world_id").notNull(),
  deletedWorldIds: text("deleted_world_ids").notNull().default("[]"),
  revision: integer("revision").notNull(),
  writeToken: text("write_token").notNull(),
  updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const worldbookParts = sqliteTable("worldbook_parts", {
  ownerId: text("owner_id").notNull(),
  kind: text("kind").notNull(),
  itemId: text("item_id").notNull(),
  partIndex: integer("part_index").notNull(),
  payload: text("payload").notNull(),
}, (table) => [primaryKey({ columns: [table.ownerId, table.kind, table.itemId, table.partIndex] })]);

export const worldbookMutations = sqliteTable("worldbook_mutations", {
  ownerId: text("owner_id").notNull(),
  mutationId: text("mutation_id").notNull(),
  digest: text("digest").notNull(),
  revision: integer("revision").notNull(),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [primaryKey({ columns: [table.ownerId, table.mutationId] })]);

// Append-only audit events are committed in the same D1 transaction as the
// world snapshot. They survive branch rewinds and backup restores.
export const worldbookEvents = sqliteTable("worldbook_events", {
  ownerId: text("owner_id").notNull(),
  worldId: text("world_id").notNull(),
  mutationId: text("mutation_id").notNull(),
  eventJson: text("event_json").notNull(),
  revision: integer("revision").notNull(),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [primaryKey({ columns: [table.ownerId, table.mutationId] }), index("worldbook_events_world_revision_idx").on(table.ownerId, table.worldId, table.revision)]);

// Drafts are not canon: kept separately so every continuation read does not
// download failed raw story batches or include them in a checkpoint.
export const worldbookSaveDrafts = sqliteTable("worldbook_save_drafts", {
  id: text("id").primaryKey().notNull(),
  ownerId: text("owner_id").notNull(),
  worldId: text("world_id").notNull(),
  mutationId: text("mutation_id").notNull(),
  payload: text("payload").notNull(),
  payloadDigest: text("payload_digest").notNull(),
  diagnostics: text("diagnostics").notNull(),
  version: integer("version").notNull().default(1),
  status: text("status").notNull().default("pending"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [
  index("save_drafts_world_status_idx").on(table.ownerId, table.worldId, table.status),
  uniqueIndex("save_drafts_mutation_idx").on(table.ownerId, table.mutationId),
]);

// Non-canonical write-ahead source. Only a verified story save closes a buffer.
export const worldbookAutosaveBuffers = sqliteTable("worldbook_autosave_buffers", {
  id: text("id").primaryKey().notNull(), ownerId: text("owner_id").notNull(),
  worldId: text("world_id").notNull(), branchId: text("branch_id").notNull(),
  baseCheckpointId: text("base_checkpoint_id").notNull(), baseReadVersion: text("base_read_version").notNull(),
  mutationId: text("mutation_id").notNull(), activeSlot: text("active_slot"),
  status: text("status").notNull().default("collecting"), version: integer("version").notNull().default(0),
  turnCount: integer("turn_count").notNull().default(0), charCount: integer("char_count").notNull().default(0),
  hasBoundary: integer("has_boundary").notNull().default(0), writeToken: text("write_token"),
  submissionDigest: text("submission_digest"), submissionPayload: text("submission_payload"),
  createdAt: text("created_at").notNull(), updatedAt: text("updated_at").notNull(),
}, (table) => [uniqueIndex("autosave_active_slot_idx").on(table.ownerId, table.activeSlot),
  index("autosave_world_status_idx").on(table.ownerId, table.worldId, table.status)]);

export const worldbookAutosaveTurns = sqliteTable("worldbook_autosave_turns", {
  ownerId: text("owner_id").notNull(), turnId: text("turn_id").notNull(), worldId: text("world_id").notNull(),
  bufferId: text("buffer_id").notNull().references(() => worldbookAutosaveBuffers.id, { onDelete: "cascade" }),
  sequence: integer("sequence").notNull(), rawText: text("raw_text").notNull(), digest: text("digest").notNull(),
  sourceCheckpointId: text("source_checkpoint_id").notNull(), sourceReadVersion: text("source_read_version").notNull(),
  boundaryJson: text("boundary_json"), createdAt: text("created_at").notNull(),
}, (table) => [primaryKey({ columns: [table.ownerId, table.turnId] }),
  uniqueIndex("autosave_turn_sequence_idx").on(table.ownerId, table.bufferId, table.sequence)]);
