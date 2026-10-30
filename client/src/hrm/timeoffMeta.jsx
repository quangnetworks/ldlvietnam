import { createContext, useContext } from 'react';
import { NavLink, useSearchParams } from 'react-router-dom';
import { api } from '../api.js';
import { useFetch } from '../context.jsx';
import { cx } from '../utils.js';

// ---------------------------------------------------------------- dữ liệu dùng chung (nhóm nghỉ, ca)
const TimeoffCtx = createContext(null);
const EMPTY = { groups: [], shifts: [], types: [], is_hr: false, see_all: false };
export function useTimeoffMeta() {
  const ctx = useContext(TimeoffCtx);
  const [own] = useFetch(() => (ctx ? Promise.resolve(null) : api.get('/timeoff/groups')), [!!ctx]);
  return ctx || own || EMPTY;
}
export function TimeoffMetaProvider({ children }) {
  const [meta] = useFetch(() => api.get('/timeoff/groups'), []);
  return <TimeoffCtx.Provider value={meta || EMPTY}>{children}</TimeoffCtx.Provider>;
}

export const STAGE = {
  pending: ['Đang chờ duyệt', 'st-pending'], approved: ['Đã phê duyệt', 'st-approved'], to_confirm: ['Chờ xác nhận', 'st-confirm'],
  confirmed: ['Đã xác nhận', 'st-confirmed'], rejected: ['Đã từ chối', 'st-rejected'], returned: ['Đã trả lại', 'st-rejected'], cancelled: ['Đã huỷ', 'st-cancelled'],
};
export const groupColor = (g) => g?.color || g?.type_color || 'var(--muted)';
/** Ô chữ cái đầu có màu của nhóm (như menu nhóm của Base Timeoff). */
export const GroupMark = ({ name, color, size = 22 }) => (
  <span className="to-mark" style={{ background: color, width: size, height: size, fontSize: size * 0.5 }}>{String(name || '?').trim().charAt(0).toUpperCase()}</span>
);

/** Menu trái: nhóm nghỉ theo loại phép (bấm để lọc Tất cả đề xuất theo nhóm). */
export function TimeoffGroupNav() {
  const { groups } = useTimeoffMeta();
  const [params] = useSearchParams();
  if (!groups?.length) return null;
  const byType = [];
  for (const g of groups) {
    const k = g.type_name || 'Khác';
    if (!byType.length || byType[byType.length - 1].k !== k) byType.push({ k, items: [] });
    byType[byType.length - 1].items.push(g);
  }
  return (
    <div className="to-groupnav">
      {byType.map((t) => (
        <div key={t.k}>
          <div className="to-groupnav-head nav-label">{t.k}</div>
          {t.items.map((g) => (
            <NavLink key={g.id} to={`/timeoff/all?group_id=${g.id}`} title={g.name}
              className={() => cx('side-link', String(g.id) === params.get('group_id') && 'active')}>
              <GroupMark name={g.name} color={groupColor(g)} size={18} /> <span className="nav-label">{g.name}</span>
            </NavLink>
          ))}
        </div>
      ))}
    </div>
  );
}


// ---------------------------------------------------------------- giờ nghỉ như Base Timeoff
const hm = (t) => String(t || '').replace(/^0(\d)/, '$1');
const ddmm = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
const nextDay = (iso) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };

/**
 * Các khung giờ nghỉ của một ngày: ["8:00-12:00", "13:00-17:00"]; không chọn ca = mọi ca chuẩn;
 * giờ thực tế qua đêm: "18:00 (29/10) - 06:00 (30/10)".
 */
export function dayTimes(item, shifts = []) {
  if (!item) return [];
  if (item.custom) {
    const { from, to } = item.custom;
    return [to <= from ? `${hm(from)} (${ddmm(item.date)}) - ${hm(to)} (${ddmm(nextDay(item.date))})` : `${hm(from)}-${hm(to)}`];
  }
  const list = item.shifts?.length ? item.shifts.map((id) => shifts.find((s) => s.id === id)).filter(Boolean) : shifts;
  return list.length ? list.map((s) => `${hm(s.start_time)}-${hm(s.end_time)}`) : ['Cả ngày'];
}

/** Dòng giờ của cả đơn: các ngày cùng khung giờ → một dòng; khác nhau → khung của ngày đầu + "…". */
export function leaveTimeText(items = [], shifts = []) {
  const texts = items.map((i) => dayTimes(i, shifts).join(' · '));
  if (!texts.length) return '';
  return texts.every((t) => t === texts[0]) ? texts[0] : `${texts[0]} …`;
}
