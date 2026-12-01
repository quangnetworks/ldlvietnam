/**
 * POST /api/v1/bingo18/ingest: bộ thu trên máy Windows gửi trang kết quả công khai của vietlott.vn lên.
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
import { ingestFromCollector } from '../services/bingoPipeline';

const Body = z.object({
  http_status: z.number().int().min(100).max(599).nullable(),
  html: z.string().max(1_000_000),
  error: z.string().max(500).nullable().optional(),
  fetched_at: z.string().max(40).nullable().optional(),
});

export async function bingoIngestHandler(c: Context<AppEnv>) {
  const expected = c.env.BINGO_INGEST_TOKEN_SHA256;
  const token = /^Bearer\s+(.+)$/i.exec(c.req.header('authorization') ?? '')?.[1]?.trim() ?? '';
  if (!expected || !/^[0-9a-f]{64}$/.test(expected) || token.length < 32 || !timingSafeEqual(await sha256Hex(token), expected)) {
    throw new ApiError(401, 'unauthorized', 'Token bộ thu không hợp lệ');
  }
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new ApiError(400, 'bad_request', 'Body phải là JSON');
  }
  const parsed = Body.safeParse(raw);
  if (!parsed.success) throw new ApiError(422, 'validation', 'Dữ liệu bộ thu không hợp lệ', parsed.error.flatten());
  const b = parsed.data;
  const actor: ActorCtx = { db: c.env.DB, actorId: 'token:bingo-collector', actorRole: 'collector', requestId: c.get('requestId') ?? null, ip: c.req.header('cf-connecting-ip') ?? null };
  const out = await ingestFromCollector(actor, { httpStatus: b.http_status, html: b.html, error: b.error ?? null, fetchedAt: b.fetched_at ?? null }, nowIso());
  return c.json({ data: out });
}
