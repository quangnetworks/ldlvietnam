import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { apiFetch, ApiClientError } from '../lib/api';
import { Button } from './ui';
import { useToast } from './toast';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const WAIT_MS = 45_000;

/**
 * "Lấy kết quả ngay": máy chủ xếp yêu cầu, bộ thu trên máy Windows (hỏi mỗi 10 giây) đọc vietlott.vn ngay và gửi
 * trang lên; nút chờ tới khi yêu cầu được xử lý rồi báo kỳ mới nhất. Trang vietlott.vn lưu đệm vài phút, nên
 * "ngay" nghĩa là nhanh nhất mà vietlott.vn đã công bố.
 */
export function FetchResultButton({ onDone }: { onDone: () => void }) {
  const toast = useToast();
  const [waiting, setWaiting] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const run = async () => {
    setWaiting(true);
    setNote(null);
    try {
      const r = await apiFetch<any>('/bingo18/fetch-now', { body: {} });
      if (!r.data.queued) {
        const s = r.data.scrape;
        toast(s?.ran && s.status === 'ok' ? 'success' : 'info', s?.reason ?? 'Đã cập nhật');
        onDone();
        return;
      }
      const reqAt: string = r.data.collector.request.requestedAt;
      setNote(r.data.collector.online ? 'Đang chờ bộ thu trên máy Windows đọc vietlott.vn (thường dưới 15 giây)…' : 'Bộ thu trên máy Windows đang không hoạt động (máy tắt hoặc chưa đăng nhập). Đang chờ…');
      const deadline = Date.now() + WAIT_MS;
      while (Date.now() < deadline) {
        await sleep(2500);
        const s = (await apiFetch<any>('/bingo18/fetch-status')).data;
        const q = s.request;
        if (!q || q.requestedAt !== reqAt || !q.fulfilledAt) continue;
        const ld = s.lastDraw;
        const draw = ld ? `#${ld.code}${ld.drawAt ? ` (quay ${ld.drawAt})` : ''}: ${ld.result.join('  ')}` : 'chưa có';
        const res = q.result;
        if (res?.inserted > 0) toast('success', `Đã có kỳ mới. Kỳ mới nhất ${draw}`);
        else if (res?.status === 'no_new') toast('info', `vietlott.vn chưa đăng kỳ mới (trang lưu đệm vài phút). Kỳ mới nhất ${draw}`);
        else toast('error', res?.message ?? 'Bộ thu không đọc được vietlott.vn');
        onDone();
        return;
      }
      toast('error', 'Bộ thu trên máy Windows chưa phản hồi trong 45 giây. Kiểm tra máy tính đã bật và bộ thu đang chạy; yêu cầu vẫn được giữ thêm ít phút.');
    } catch (e) {
      toast('error', e instanceof ApiClientError ? e.message : 'Có lỗi xảy ra');
    } finally {
      setWaiting(false);
      setNote(null);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button onClick={run} loading={waiting}>
        <RefreshCw className="h-4 w-4" aria-hidden /> Lấy kết quả ngay
      </Button>
      {note && (
        <span role="status" className="text-sm text-muted">
          {note}
        </span>
      )}
    </div>
  );
}
