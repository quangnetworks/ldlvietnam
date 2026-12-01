import { useEffect, useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { apiFetch, ApiClientError } from '../lib/api';
import { useApi } from '../lib/hooks';
import { dateTime, num, pct, pv } from '../lib/format';
import { Badge, Button, Card, ErrorState, Kpi, LoadingBlock, Notice, Pagination, RecordLead, Table, Td } from './ui';
import { useToast } from './toast';

const errMsg = (e: unknown) => (e instanceof ApiClientError ? e.message : 'Có lỗi xảy ra');
const mmss = (s: number) => `${String(Math.floor(Math.max(0, s) / 60)).padStart(2, '0')}:${String(Math.max(0, s) % 60).padStart(2, '0')}`;
const gainTxt = (g: number | null | undefined, d = 2) => (g == null ? '—' : `${g >= 0 ? '+' : ''}${num(g * 1000, d)}‰`);
const timeOnly = (s: string | null | undefined) => (s ? new Date(s).toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour12: false }) : '—');

const SOURCE_STATUS: Record<string, { label: string; tone: 'good' | 'warn' | 'bad' | 'default' }> = {
  ok: { label: 'Đọc được', tone: 'good' },
  no_new: { label: 'Chưa có kỳ mới', tone: 'default' },
  blocked: { label: 'Bị từ chối', tone: 'bad' },
  http_error: { label: 'Lỗi HTTP', tone: 'warn' },
  structure_changed: { label: 'Trang đổi cấu trúc', tone: 'bad' },
  network_error: { label: 'Lỗi mạng', tone: 'warn' },
};

interface Mk {
  sum: number[];
  bsd: { big: number; small: number; draw: number };
  faces: { face: number; any: number; exact: number[] }[];
  pair: number;
  anyTriple: number;
  triples: number[];
}

/** Một bảng thị trường: mỗi hàng là một cửa, mỗi cột là một nguồn xác suất. */
function MarketTable({ rows, cols }: { rows: { label: string; pick: (m: Mk) => number }[]; cols: { label: string; mk: Mk | null; tone?: string }[] }) {
  const shown = cols.filter((c) => c.mk);
  return (
    <Table head={['Cửa', ...shown.map((c) => c.label)]}>
      {rows.map((r) => (
        <tr key={r.label}>
          <Td>{r.label}</Td>
          {shown.map((c) => (
            <Td key={c.label} className={`measured ${c.tone ?? ''}`}>
              {pct(r.pick(c.mk as Mk), 2)}
            </Td>
          ))}
        </tr>
      ))}
    </Table>
  );
}

function RngCard() {
  const q = useApi<any>('/bingo18/forecast/rng');
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <LoadingBlock rows={3} />;
  const r = q.data.report;
  const top = [...r.tests].sort((a: any, b: any) => a.qValue - b.qValue).slice(0, 8);
  return (
    <Card
      title="Giám sát RNG"
      subtitle={`${r.headline} Tính lúc ${dateTime(q.data.computedAt)}.`}
      actions={<Badge tone={r.verdict === 'alarm' ? 'bad' : r.verdict === 'ok' ? 'good' : 'default'}>{r.verdict === 'alarm' ? 'Có báo động' : r.verdict === 'ok' ? 'Bình thường' : 'Chưa đủ dữ liệu'}</Badge>}
    >
      {q.data.quality && (
        <p className="mb-3 text-sm text-muted">
          Cửa sổ {num(q.data.quality.window)} kỳ, từ #{q.data.quality.fromCode} đến #{q.data.quality.toCode}; thiếu {num(q.data.quality.missing)} mã kỳ trong khoảng này.
        </p>
      )}
      {top.length > 0 && (
        <Table head={['Kiểm định', 'Cửa sổ', 'Thống kê', 'p', 'q (FDR)', 'Kết luận']}>
          {top.map((t: any) => (
            <tr key={`${t.window}-${t.key}`}>
              <Td>{t.name}</Td>
              <Td className="measured">{num(t.window)}</Td>
              <Td className="measured">{num(t.statistic, 3)}</Td>
              <Td className="measured">{pv(t.pValue)}</Td>
              <Td className="measured">{pv(t.qValue)}</Td>
              <Td>{t.alarm ? <Badge tone="bad">Bất thường</Badge> : <span className="text-muted">Phù hợp ngẫu nhiên</span>}</Td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

function HistoryCard() {
  const [page, setPage] = useState(1);
  const q = useApi<any>(`/bingo18/forecast/history?page=${page}&page_size=20`);
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  return (
    <Card title="Dự báo đã khoá" subtitle="Mỗi dòng khoá trước khi kết quả kỳ đó vào hệ thống (có mã hash). Dòng tạo muộn hơn kết quả bị loại khỏi chấm điểm.">
      {!q.data ? (
        <LoadingBlock rows={4} />
      ) : (
        <>
          <Table head={['Kỳ', 'Khoá lúc', 'Kết quả', 'Mô hình hiển thị', 'Điểm mô hình hiển thị', 'Trạng thái']}>
            {q.data.map((r: any) => (
              <tr key={r.targetCode}>
                <Td className="measured text-cool">#{r.targetCode}</Td>
                <Td className="measured">{dateTime(r.lockedAt)}</Td>
                <Td className="measured">{r.result ? r.result.join('  ') : '—'}</Td>
                <Td>{r.displayModel === 'uniform' ? 'Lý thuyết' : r.displayModel}</Td>
                <Td className="measured">{r.gains ? gainTxt(r.gains[r.displayModel], 1) : '—'}</Td>
                <Td>{r.voidReason ? <Badge tone="warn">Không chấm</Badge> : r.result ? <Badge tone="good">Đã chấm</Badge> : <span className="text-muted">Chờ kết quả</span>}</Td>
              </tr>
            ))}
          </Table>
          <Pagination meta={q.meta as any} onPage={setPage} />
        </>
      )}
    </Card>
  );
}

function SourceCard({ isAdmin, enabled, onChanged }: { isAdmin: boolean; enabled: boolean; onChanged: () => void }) {
  const toast = useToast();
  const [page, setPage] = useState(1);
  const [tick, setTick] = useState(0);
  const q = useApi<any>(`/bingo18/source-health?page=${page}&page_size=10&_=${tick}`);
  const toggle = async () => {
    try {
      await apiFetch('/bingo18/source-settings', { method: 'PUT', body: { enabled: !enabled } });
      toast('success', enabled ? 'Đã tắt nguồn vietlott.vn' : 'Đã bật nguồn vietlott.vn');
      onChanged();
    } catch (e) {
      toast('error', errMsg(e));
    }
  };
  const resolve = async (code: string, keep: 'official' | 'existing') => {
    try {
      await apiFetch(`/bingo18/conflicts/${code}/resolve`, { body: { keep } });
      toast('success', `Đã xử lý xung đột kỳ #${code}`);
      setTick((x) => x + 1);
      onChanged();
    } catch (e) {
      toast('error', errMsg(e));
    }
  };
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  return (
    <Card
      title="Nguồn dữ liệu"
      subtitle="vietlott.vn từ chối máy chủ Cloudflare, nên bộ thu trên máy Windows của bạn đọc trang kết quả công khai ở phút 2 và phút 5 sau mỗi kỳ (tối đa 2 lần) rồi gửi lên. Bị từ chối thì tự dừng 1 giờ, không thử vượt chặn. Nguồn mở bù dữ liệu mỗi giờ."
      actions={isAdmin && <Button onClick={toggle}>{enabled ? 'Tắt nguồn vietlott.vn' : 'Bật nguồn vietlott.vn'}</Button>}
    >
      {!q.data ? (
        <LoadingBlock rows={3} />
      ) : (
        <div className="space-y-4">
          {q.data.conflicts.length > 0 && (
            <Table head={['Kỳ', 'Số đã lưu', 'Số trên vietlott.vn', 'Phát hiện', '']}>
              {q.data.conflicts.map((c: any) => (
                <tr key={c.code}>
                  <Td className="measured text-cool">#{c.code}</Td>
                  <Td className="measured">{c.existing.result.join('  ')}</Td>
                  <Td className="measured">{c.official.result.join('  ')}</Td>
                  <Td className="measured">{dateTime(c.detectedAt)}</Td>
                  <Td>
                    {isAdmin && (
                      <div className="flex flex-wrap gap-2">
                        <Button variant="primary" onClick={() => resolve(c.code, 'official')}>
                          Giữ số vietlott.vn
                        </Button>
                        <Button onClick={() => resolve(c.code, 'existing')}>Giữ số đã lưu</Button>
                      </div>
                    )}
                  </Td>
                </tr>
              ))}
            </Table>
          )}
          <Table head={['Lúc', 'Nguồn', 'Trạng thái', 'HTTP', 'Kỳ đọc / mới / xác minh', 'Ghi chú']}>
            {q.data.events.map((e: any) => (
              <tr key={e.id}>
                <Td className="measured">{dateTime(e.checked_at)}</Td>
                <Td>{e.source.includes('bộ thu') ? 'Bộ thu Windows' : e.trigger_kind === 'cron' ? 'Máy chủ, tự động' : 'Máy chủ, thủ công'}</Td>
                <Td>
                  <Badge tone={SOURCE_STATUS[e.status]?.tone ?? 'default'}>{SOURCE_STATUS[e.status]?.label ?? e.status}</Badge>
                </Td>
                <Td className="measured">{e.http_status ?? '—'}</Td>
                <Td className="measured">{`${e.rows_read} / ${e.new_rows} / ${e.verified_rows}`}</Td>
                <Td className="text-muted">{e.message}</Td>
              </tr>
            ))}
          </Table>
          <Pagination meta={q.meta as any} onPage={setPage} />
        </div>
      )}
    </Card>
  );
}

/** Dự báo xác suất Bingo18: khoá trước mỗi kỳ, chấm sau, chỉ thay lý thuyết khi có bằng chứng thống kê. */
export function BingoForecastTab() {
  const toast = useToast();
  const me = useApi<{ role: string }>('/me');
  const isAdmin = me.data?.role === 'admin';
  const [tick, setTick] = useState(0);
  const q = useApi<any>(`/bingo18/forecast?_=${tick}`);
  const d = q.data;
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const fetchedAt = useMemo(() => Date.now(), [d]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  // Làm mới mỗi phút (pipeline chạy mỗi phút) và ngay khi sang kỳ mới.
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 60_000);
    return () => clearInterval(t);
  }, []);
  const left = d?.schedule?.secondsToCutoff != null ? d.schedule.secondsToCutoff - Math.floor((now - fetchedAt) / 1000) : null;
  useEffect(() => {
    if (left != null && left <= -45) setTick((x) => x + 1);
  }, [left != null && left <= -45]);
  const fetchNow = async () => {
    setBusy(true);
    try {
      const r = await apiFetch<any>('/bingo18/fetch-now', { body: {} });
      const s = r.data.scrape;
      toast(s?.ran && s.status === 'ok' ? 'success' : 'error', s?.ran ? s.reason : (s?.reason ?? 'Không đọc nguồn'));
      setTick((x) => x + 1);
    } catch (e) {
      toast('error', errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!d) return <LoadingBlock rows={8} />;
  const th = d.markets.theory as Mk;
  const disp = d.champion ? (d.markets.display as Mk) : null;
  const lead = d.markets.leader;
  const recent = d.markets.recent;
  const cols = [
    { label: 'Lý thuyết', mk: th },
    { label: d.champion ? `Đang dùng: ${d.leaderboard.find((r: any) => r.model === d.champion)?.name}` : '', mk: disp },
    { label: lead ? `Dẫn đầu (chưa đạt ngưỡng): ${lead.name}` : '', mk: lead && lead.model !== d.champion ? lead.markets : null, tone: 'text-muted' },
    { label: recent ? `${num(recent.draws)} kỳ gần nhất` : '', mk: recent?.markets ?? null, tone: 'text-muted' },
  ];
  const last = d.data.lastDraw;
  const src = d.data.source;
  const chk = src.lastCheck;
  return (
    <div className="space-y-5">
      <RecordLead
        badge={<Badge tone={d.champion ? 'warn' : 'info'}>{d.forecast ? `Dự báo khoá cho kỳ #${d.forecast.targetCode}${d.forecast.targetDrawAt ? `, quay ${d.forecast.targetDrawAt}` : ''}` : 'Chưa khoá dự báo'}</Badge>}
        headline={d.headline}
        reasons={d.reasons}
        actions={
          isAdmin && (
            <Button onClick={fetchNow} loading={busy}>
              <RefreshCw className="h-4 w-4" aria-hidden /> Lấy kết quả ngay
            </Button>
          )
        }
        reading={
          d.schedule.nextDrawAt
            ? { label: `Còn lại đến lúc ngừng bán kỳ ${d.schedule.nextDrawAt}`, value: mmss(left ?? 0), note: d.forecast ? `Dự báo khoá lúc ${timeOnly(d.forecast.lockedAt)} từ ${num(d.forecast.basedOnCount)} kỳ đã có. ${d.forecast.targetDrawAt && d.schedule.lastDrawAt && d.forecast.targetDrawAt <= d.schedule.lastDrawAt ? `Kỳ #${d.forecast.targetCode} đã quay lúc ${d.forecast.targetDrawAt} nhưng kết quả chưa có trên vietlott.vn (trang lưu đệm vài phút); dự báo vẫn khoá trước khi hệ thống biết kết quả.` : `Kỳ #${d.forecast.targetCode} là kỳ kế tiếp sau kỳ mới nhất trong hệ thống.`}` : undefined }
            : { label: 'Hết kỳ quay hôm nay', value: '21:53', note: 'Kỳ đầu ngày mai quay lúc 06:05.' }
        }
      />

      {src.enabled && !src.cloud && d.schedule.lastDrawAt && d.schedule.nextDrawAt && (!d.data.collector || d.data.collector.minutesAgo > 15) && (
        <Notice tone="warn">
          {d.data.collector ? `Bộ thu Windows chưa gửi dữ liệu từ ${dateTime(d.data.collector.lastAt)}.` : 'Chưa nhận được dữ liệu nào từ bộ thu Windows.'} Kiểm tra máy tính đã bật và bộ thu đang chạy (node scripts/bingo-collector.mjs status). Trong lúc đó kết quả đến từ nguồn mở mỗi giờ và nhập tay.
        </Notice>
      )}
      {!src.enabled && <Notice tone="warn">Nguồn vietlott.vn đang tắt: kết quả chỉ đến từ nguồn mở (mỗi giờ) và nhập tay.</Notice>}
      {src.pausedUntil && <Notice tone="bad">Nguồn vietlott.vn tạm dừng đến {dateTime(src.pausedUntil)}: {src.lastMessage}</Notice>}
      {d.data.openConflicts > 0 && <Notice tone="warn">{d.data.openConflicts} kỳ có số khác nhau giữa vietlott.vn và dữ liệu đã lưu; xem mục Nguồn dữ liệu.</Notice>}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="Kỳ mới nhất trong hệ thống" value={last ? `#${last.code}` : '—'} hint={last ? `${last.result.join('  ')}${last.drawAt ? `, quay ${last.drawAt}` : ''}, ${last.verified ? 'đã xác minh' : 'chưa xác minh'}` : 'Chưa có dữ liệu'} />
        <Kpi label="Bộ thu Windows gửi gần nhất" value={d.data.collector ? timeOnly(d.data.collector.lastAt) : '—'} tone={d.data.collector && SOURCE_STATUS[d.data.collector.status]?.tone === 'bad' ? 'bad' : 'default'} hint={d.data.collector ? (SOURCE_STATUS[d.data.collector.status]?.label ?? d.data.collector.status) : chk ? `Máy chủ đọc lúc ${timeOnly(chk.checked_at)}: ${SOURCE_STATUS[chk.status]?.label ?? chk.status}` : 'Chưa nhận dữ liệu'} />
        <Kpi label="Kỳ đã chấm" value={num(d.counts.scored)} hint={`${num(d.counts.voided)} kỳ không chấm vì khoá muộn`} />
        <Kpi label="Lịch sử dùng để học" value={num(d.counts.history)} hint={d.model ? `Dựng lại ${dateTime(d.model.rebuiltAt)}, nửa chu kỳ tự chỉnh ${num(d.model.tunedHalfLife)}` : undefined} />
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card title="Lớn / Nhỏ / Hoà" subtitle="Lớn: tổng 12 đến 18. Nhỏ: 3 đến 9. Hoà: 10 hoặc 11.">
          <MarketTable
            cols={cols}
            rows={[
              { label: 'Lớn', pick: (m) => m.bsd.big },
              { label: 'Nhỏ', pick: (m) => m.bsd.small },
              { label: 'Hoà', pick: (m) => m.bsd.draw },
            ]}
          />
        </Card>
        <Card title="Bộ đôi / bộ ba" subtitle="Bộ đôi: đúng hai số trùng. Bộ ba: cả ba số trùng.">
          <MarketTable
            cols={cols}
            rows={[
              { label: 'Có đúng một cặp trùng', pick: (m) => m.pair },
              { label: 'Bộ ba bất kỳ', pick: (m) => m.anyTriple },
              ...[1, 2, 3, 4, 5, 6].map((k) => ({ label: `Bộ ba ${k}-${k}-${k}`, pick: (m: Mk) => m.triples[k - 1] })),
            ]}
          />
        </Card>
        <Card title="Từng số 1 đến 6" subtitle="Xác suất số đó xuất hiện ít nhất một lần trong 3 số; lý thuyết 91/216 cho mọi số.">
          <MarketTable cols={cols} rows={[1, 2, 3, 4, 5, 6].map((k) => ({ label: `Số ${k}`, pick: (m: Mk) => m.faces[k - 1].any }))} />
        </Card>
        <Card title="Tổng 3 số" subtitle="16 giá trị từ 3 đến 18; 10 và 11 dễ ra nhất (27/216).">
          <MarketTable cols={cols} rows={th.sum.map((_, i) => ({ label: `Tổng ${i + 3}`, pick: (m: Mk) => m.sum[i] }))} />
        </Card>
      </div>

      <Card
        title="Bảng xếp hạng mô hình"
        subtitle="Điểm là ln(xác suất mô hình ÷ xác suất lý thuyết) của kết quả thật, chấm trên dự báo đã khoá trước. Dương là đoán tốt hơn ngẫu nhiên. Cột tiến độ là bằng chứng tích luỹ so với ngưỡng lên ngôi."
      >
        <Table head={['Mô hình', 'Trạng thái', 'Kỳ đã chấm', 'Điểm TB mỗi kỳ (khoảng 95%)', 'Tiến độ tới ngưỡng', '1.000 kỳ gần nhất', 'Brier L/N/H', 'RPS tổng']}>
          {d.leaderboard.map((r: any) => (
            <tr key={r.model}>
              <Td title={r.description}>{r.name}</Td>
              <Td>{r.status === 'champion' ? <Badge tone="warn">Đang dùng</Badge> : r.model === 'uniform' ? <span className="text-muted">Mốc so sánh</span> : <span className="text-muted">Thử thách</span>}</Td>
              <Td className="measured">{num(r.draws)}</Td>
              <Td className="measured whitespace-nowrap">{r.model === 'uniform' ? '0' : r.draws > 1 ? `${gainTxt(r.meanGain)} (${gainTxt(r.ci95.low)} đến ${gainTxt(r.ci95.high)})` : '—'}</Td>
              <Td className="measured">{r.model === 'uniform' ? '—' : `${num(r.progress)}%`}</Td>
              <Td className="measured">{r.recentDraws ? gainTxt(r.recentMean) : '—'}</Td>
              <Td className="measured">{num(r.brierBsd, 4)}</Td>
              <Td className="measured">{num(r.rpsSum, 4)}</Td>
            </tr>
          ))}
        </Table>
        {d.calibration && d.calibration.points.length > 0 && (
          <div className="mt-4">
            <h3 className="mb-2 text-sm font-medium text-ink">Hiệu chỉnh P(Lớn) của mô hình dẫn đầu</h3>
            <Table head={['Mô hình dự báo', 'Thực tế ra Lớn', 'Số kỳ']}>
              {d.calibration.points.map((p: any) => (
                <tr key={p.bin}>
                  <Td className="measured">{pct(p.predicted, 1)}</Td>
                  <Td className="measured">{pct(p.observed, 1)}</Td>
                  <Td className="measured">{num(p.n)}</Td>
                </tr>
              ))}
            </Table>
          </div>
        )}
        {d.events.length > 0 && (
          <ul className="mt-4 space-y-1 text-sm text-ink-2">
            {d.events.map((e: any) => (
              <li key={`${e.at}-${e.model}-${e.kind}`}>
                {dateTime(e.at)}: {e.kind === 'promote' ? 'lên ngôi' : 'bị hạ'} {e.model}. {e.detail}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <RngCard />
      <HistoryCard />
      <SourceCard isAdmin={isAdmin} enabled={src.enabled} onChanged={() => setTick((x) => x + 1)} />
    </div>
  );
}
