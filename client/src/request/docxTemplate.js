/**
 * Mẫu in tự động (docx) của nhóm đề xuất (như Base Timeoff / Request): quản trị viên tải lên file Word có
 * các chỗ điền {{ma_de_xuat}}, {{tieu_de}}, {{nguoi_tao}}… hoặc {{<mã trường>}} / {{<tên trường>}};
 * người dùng bấm "In theo mẫu" để tải về file Word đã điền dữ liệu của đề xuất.
 */
import { api } from '../api.js';
import { fieldDisplay, flowLabel, STATUS } from './fields.jsx';
import { fmtDate, fmtDateTime } from '../utils.js';

const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
const xml = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  .replace(/\r?\n/g, '</w:t><w:br/><w:t xml:space="preserve">');

/** Giá trị các chỗ điền của một đề xuất (khóa đã chuẩn hoá: chữ thường, không dấu, "_"). */
export function templateValues(q) {
  const usersById = Object.fromEntries((q.users || []).map((u) => [u.id, u.name]));
  const v = {
    ma_de_xuat: `#${q.id}`, tieu_de: q.title, nguoi_tao: q.creator_name, chuc_danh: q.creator_title || '', phong_ban: q.creator_department || '',
    nhom: q.group_name || 'Đề xuất trực tiếp', quy_trinh: flowLabel(q.group_flow || q.flow), trang_thai: STATUS[q.status]?.label || q.status,
    ngay_tao: fmtDate(q.created_at), thoi_gian_tao: fmtDateTime(q.created_at), ngay_hoan_tat: q.completed_at ? fmtDateTime(q.completed_at) : '',
    noi_dung: q.content || '', ngay_in: fmtDate(new Date().toISOString()),
    nguoi_duyet: q.approvers.filter((a) => a.status !== 'skipped').map((a) => `${a.name}${a.status === 'approved' ? ' (đã duyệt)' : ''}`).join(', '),
  };
  q.approvers.forEach((a, i) => { v[`nguoi_duyet_${i + 1}`] = a.name; v[`y_kien_${i + 1}`] = a.comment || ''; });
  for (const f of q.fields || []) {
    const val = fieldDisplay(f, q.data?.[f.key], usersById);
    v[fold(f.key)] = val;
    v[fold(f.label)] = val;
  }
  const lv = q.data?.leave;
  if (lv) Object.assign(v, { ngay_nghi: lv.from === lv.to ? fmtDate(lv.from) : `${fmtDate(lv.from)} – ${fmtDate(lv.to)}`, so_ngay: String(lv.days).replace('.', ','), tu_ngay: fmtDate(lv.from), den_ngay: fmtDate(lv.to) });
  return v;
}

/** Điền mẫu: chỗ điền có thể bị Word tách qua nhiều đoạn chữ (run) — bỏ thẻ XML bên trong {{…}} rồi thay. */
function fill(docXml, values) {
  return docXml.replace(/\{(?:<[^>]+>)*\{((?:<[^>]+>|[^{}])*?)\}(?:<[^>]+>)*\}/g, (m, inner) => {
    const key = fold(inner.replace(/<[^>]+>/g, ''));
    return key in values ? xml(values[key]) : m;
  });
}

export async function downloadFilledDocx(q, file) {
  const { default: JSZip } = await import('jszip');
  const res = await fetch(api.url(`/request-groups/${q.group_id}/files/${file.id}`), { credentials: 'include' });
  if (!res.ok) throw new Error('Không tải được mẫu in');
  const zip = await JSZip.loadAsync(await res.arrayBuffer());
  const values = templateValues(q);
  const parts = Object.keys(zip.files).filter((n) => /^word\/(document|header\d*|footer\d*)\.xml$/.test(n));
  for (const n of parts) zip.file(n, fill(await zip.file(n).async('string'), values));
  const blob = await zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${String(q.title).replace(/[\\/:*?"<>|]/g, '').slice(0, 80)} #${q.id}.docx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export const TEMPLATE_KEYS = 'ma_de_xuat, tieu_de, nguoi_tao, chuc_danh, phong_ban, nhom, quy_trinh, trang_thai, ngay_tao, thoi_gian_tao, ngay_hoan_tat, noi_dung, nguoi_duyet, nguoi_duyet_1, y_kien_1, ngay_in, ngay_nghi, so_ngay, tu_ngay, den_ngay + mã / tên từng trường';
