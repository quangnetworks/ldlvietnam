/**
 * Bộ thu Bingo18 trên máy Windows.
 *  - POST /api/v1/bingo18/ingest: gửi trang kết quả công khai của vietlott.vn lên.
 *  - GET  /api/v1/bingo18/ingest/pending: hỏi xem có ai vừa bấm "Lấy kết quả ngay" không (bộ thu hỏi mỗi 10 giây),
 *    đồng thời báo bộ thu còn sống (nhịp tim).
 *
 * Đăng ký TRƯỚC middleware xác thực chung và chỉ chấp nhận đúng token bộ thu (so SHA-256 với
 * BINGO_INGEST_TOKEN_SHA256). Token quản trị/người xem không dùng được ở đây, và token bộ thu không dùng được
 * ở bất kỳ API nào khác (quyền tối thiểu). Máy chủ tự phân tích HTML bằng cùng bộ đọc đã kiểm thử.
 */
import type { Context } from 'hono';
import { z } from 'zod';
import type { ActorCtx } from '../lib/audit';
import { sha256Hex, timingSafeEqual } from '../lib/hash';
import { ApiError, nowIso } from '../lib/http';
import type { AppEnv } from '../lib/types';
import { REQUEST_TTL_MS, collectorHeartbeat, fulfillCollectorRequest, ingestFromCollector, isPending, loadState, type CollectorRequest } from '../services/bingoPipeline';

const Body = z.object({
  http_status: z.number().int().min(100).max(599).nullable(),
  html: z.string().max(1_000_000),
  error: z.string().max(500).nullable().optional(),
  fetched_at: z.string().max(40).nullable().optional(),
});

async function requireCollector(c: Context<AppEnv>): Promise<ActorCtx> {
  const expected = c.env.BINGO_INGEST_TOKEN_SHA256;
  const token = /^Bearer\s+(.+)$/i.exec(c.req.header('authorization') ?? '')?.[1]?.trim() ?? '';
  if (!expected || !/^[0-9a-f]{64}$/.test(expected) || token.length < 32 || !timingSafeEqual(await sha256Hex(token), expected)) {
    throw new ApiError(401, 'unauthorized', 'Token bộ thu không hợp lệ');
  }
  return { db: c.env.DB, actorId: 'token:bingo-collector', actorRole: 'collector', requestId: c.get('requestId') ?? null, ip: c.req.header('cf-connecting-ip') ?? null };
}

export async function bingoIngestHandler(c: Context<AppEnv>) {
  const actor = await requireCollector(c);
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new ApiError(400, 'bad_request', 'Body phải là JSON');
  }
  const parsed = Body.safeParse(raw);
  if (!parsed.success) throw new ApiError(422, 'validation', 'Dữ liệu bộ thu không hợp lệ', parsed.error.flatten());
  const b = parsed.data;
  const now = nowIso();
  const out = await ingestFromCollector(actor, { httpStatus: b.http_status, html: b.html, error: b.error ?? null, fetchedAt: b.fetched_at ?? null }, now);
  await collectorHeartbeat(actor.db, now, true);
  await fulfillCollectorRequest(actor.db, now, out);
  return c.json({ data: out });
}

export async function bingoCollectorPollHandler(c: Context<AppEnv>) {
  const actor = await requireCollector(c);
  const now = nowIso();
  await collectorHeartbeat(actor.db, now, false);
  const req = await loadState<CollectorRequest>(actor.db, 'collector_request');
  return c.json({ data: { pending: isPending(req, now), requestedAt: req?.requestedAt ?? null, ttlSeconds: REQUEST_TTL_MS / 1000 } });
}
