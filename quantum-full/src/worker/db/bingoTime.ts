import { BINGO_PER_DAY, drawTimeOf, firstCodeOfDay } from '../../engine/bingoLive';

/** Ngày đủ 159 kỳ gần nhất (trong 14 ngày) làm mốc suy mã kỳ đầu ngày. */
export async function dayAnchor(db: D1Database, date: string): Promise<{ date: string; firstCode: number } | null> {
  const from = new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) - 14 * 86_400_000).toISOString().slice(0, 10);
  const row = await db
    .prepare(
      `SELECT draw_date AS d, MIN(draw_code) AS first FROM bingo18_draws
       WHERE draw_date BETWEEN ? AND ? AND verification_status != 'rejected'
       GROUP BY draw_date HAVING COUNT(*) = ? ORDER BY draw_date DESC LIMIT 1`,
    )
    .bind(from, date, BINGO_PER_DAY)
    .first<{ d: string; first: string }>();
  return row ? { date: row.d, firstCode: Number(row.first) } : null;
}

/** Kết quả trong ngày kèm giờ quay suy ra (null nếu không suy được chắc chắn), mới nhất trước. */
export async function dayResults(db: D1Database, date: string, limit = 40): Promise<{ code: string; drawAt: string | null; result: number[]; verified: boolean }[]> {
  const first = firstCodeOfDay(date, await dayAnchor(db, date));
  const { results } = await db
    .prepare("SELECT draw_code, d1, d2, d3, verification_status FROM bingo18_draws WHERE draw_date = ? AND verification_status != 'rejected' ORDER BY draw_code DESC LIMIT ?")
    .bind(date, limit)
    .all<{ draw_code: string; d1: number; d2: number; d3: number; verification_status: string }>();
  return results.map((r) => ({ code: r.draw_code, drawAt: drawTimeOf(r.draw_code, first), result: [r.d1, r.d2, r.d3], verified: r.verification_status === 'verified' }));
}
