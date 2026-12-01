import { describe, expect, it } from 'vitest';
import { classifyResponse, parseVietlottBingo } from '../../src/worker/services/vietlottBingo';
import { VIETLOTT_BINGO_TABLE } from '../vietlottFixtures';

describe('Đọc trang kết quả công khai vietlott.vn', () => {
  it('Đọc đủ 6 kỳ từ bảng thật: ngày, mã kỳ, 3 số', () => {
    const { rows, rejected } = parseVietlottBingo(VIETLOTT_BINGO_TABLE);
    expect(rejected).toBe(0);
    expect(rows).toHaveLength(6);
    expect(rows[0]).toEqual({ code: '0198838', date: '2026-12-01', result: [1, 4, 6] });
    expect(rows.map((r) => r.code)).toEqual(['0198838', '0198837', '0198836', '0198835', '0198834', '0198833']);
    for (const r of rows) for (const x of r.result) expect(x).toBeGreaterThanOrEqual(1);
  });

  it('Bỏ dòng có tổng không khớp hoặc số ngoài 1 đến 6', () => {
    const broken = VIETLOTT_BINGO_TABLE.replace('<span class="bong_tron_bingo small">1</span>', '<span class="bong_tron_bingo small">2</span>');
    const { rows, rejected } = parseVietlottBingo(broken);
    expect(rows).toHaveLength(5);
    expect(rejected).toBe(1);
    expect(parseVietlottBingo(VIETLOTT_BINGO_TABLE.replace(/>4<\/span>/, '>9</span>')).rejected).toBe(1);
  });

  it('Phân loại: bị chặn, lỗi HTTP, đổi cấu trúc, đọc được', () => {
    expect(classifyResponse(403, '').status).toBe('blocked');
    expect(classifyResponse(429, '').status).toBe('blocked');
    expect(classifyResponse(200, '<html><title>Just a moment...</title><div id="cf-chl-widget"></div></html>').status).toBe('blocked');
    expect(classifyResponse(500, '').status).toBe('http_error');
    expect(classifyResponse(200, '<html><body>Trang mới</body></html>').status).toBe('structure_changed');
    const ok = classifyResponse(200, `<html>${VIETLOTT_BINGO_TABLE}</html>`);
    expect(ok.status).toBe('ok');
    expect(ok.rows).toHaveLength(6);
  });
});
