import { useState } from 'react';
import { CalendarPlus, CalendarRange, CheckCircle2, Info, Trash2, TriangleAlert } from 'lucide-react';
import { cx } from '../utils.js';
import { dayTimes } from './timeoffMeta.jsx';

const DOW = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dow = (iso) => new Date(`${iso}T00:00:00Z`).getUTCDay();
const vnToday = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
export const fmtDay = (iso) => (iso ? `${DOW[dow(iso)]} ${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '');
export const fmtNum = (n) => String(Math.round((Number(n) || 0) * 100) / 100).replace('.', ',');
const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
/** Số giờ từ a đến b (qua nửa đêm nếu b ≤ a). */
export const spanHours = (a, b) => { const d = toMin(b) - toMin(a); return (d > 0 ? d : d + 1440) / 60; };

/** Ngày có ca theo cài đặt hiển thị trên client (ngày lễ do server bỏ qua khi gửi). */
const hasShift = (iso, saturday) => dow(iso) !== 0 && (dow(iso) !== 6 || saturday !== 'off');
const nextShiftDay = (iso, saturday) => { let d = addDays(iso, 1); for (let i = 0; i < 7 && !hasShift(d, saturday); i++) d = addDays(d, 1); return d; };
/** Ca có trong ngày: Thứ 7 chỉ làm sáng → chỉ ca sáng. */
const shiftsOn = (iso, saturday, shifts) => (dow(iso) === 6 && saturday === 'am' ? shifts.filter((s) => s.start_time < '12:00') : shifts);

/** Luật của nhóm nghỉ hiển thị trên form (như banner luật của Base Timeoff). */
export function LeaveRules({ policy }) {
  if (!policy) return null;
  const rules = [];
  const tag = policy.rule_mode === 'block' ? '[Bắt buộc]' : '[Cảnh báo]';
  if (policy.min_advance_days != null) rules.push(`${tag} ${policy.min_advance_days >= 0 ? `Tạo trước ít nhất ${policy.min_advance_days} ngày` : `Được tạo sau tối đa ${-policy.min_advance_days} ngày`}`);
  if (policy.max_days) rules.push(`${tag} Tối đa ${fmtNum(policy.max_days)} ngày trên một đơn (bỏ qua ngày không có ca)`);
  if (policy.max_per_cycle) rules.push(`${tag} Tối đa ${policy.max_per_cycle} đơn mỗi chu kỳ tháng`);
  if (policy.limit_balance) rules.push('[Bắt buộc] Không vượt số dư quỹ ngày nghỉ');
  rules.push(policy.funds?.length ? `Trừ quỹ: ${policy.funds.join(' → ')}${policy.paid ? '' : ' · không hưởng lương'}` : policy.paid ? 'Không trừ quỹ phép · có hưởng lương' : 'Không trừ quỹ phép · không hưởng lương');
  return (
    <div className="lv-rules"><Info size={15} /><ul>{rules.map((r) => <li key={r}>{r}</li>)}</ul></div>
  );
}

/**
 * Chọn ngày × ca cho đơn nghỉ: mỗi dòng một ngày, tick ca (không tick = cả ngày).
 * "+ Thêm ngày nối tiếp" thêm ngày có ca kế tiếp; "+ Thêm khoảng ngày" thêm mọi ngày có ca trong khoảng.
 * value = [{ date, shifts: [id] }]
 */
export function LeavePicker({ shifts = [], value = [], onChange, saturday = 'off' }) {
  const [range, setRange] = useState(null);
  const items = Array.isArray(value) ? value : [];
  const set = (next) => onChange([...next].sort((a, b) => (a.date < b.date ? -1 : 1)));
  const update = (i, patch) => set(items.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const addDate = (date) => { if (date && !items.some((x) => x.date === date)) set([...items, { date, shifts: [] }]); };
  const last = items[items.length - 1]?.date;
  const dayHours = shifts.reduce((n, s) => n + spanHours(s.start_time, s.end_time), 0) || 8;
  const valueOf = (x) => {
    if (x.custom) return x.custom.from && x.custom.to && x.custom.from !== x.custom.to ? Math.min(1, spanHours(x.custom.from, x.custom.to) / dayHours) : 0;
    if (!hasShift(x.date, saturday)) return 0;
    const avail = shiftsOn(x.date, saturday, shifts);
    const picked = avail.filter((s) => x.shifts?.includes(s.id));
    const chosen = picked.length ? picked : avail;
    if (chosen.length === shifts.length) return 1;
    const total = shifts.reduce((n, s) => n + s.value, 0) || 1;
    return Math.min(1, chosen.reduce((n, s) => n + s.value, 0) / total);
  };
  const total = items.reduce((n, x) => n + valueOf(x), 0);
  const addRange = () => {
    if (!range?.from || !range?.to || range.to < range.from) return;
    const add = [];
    for (let d = range.from, i = 0; d <= range.to && i < 62; d = addDays(d, 1), i++) if (hasShift(d, saturday) && !items.some((x) => x.date === d)) add.push({ date: d, shifts: [] });
    set([...items, ...add]);
    setRange(null);
  };
  return (
    <div className="lv-picker">
      {items.length === 0 && <p className="muted small">Chưa chọn ngày nghỉ. Thêm ngày bắt đầu hoặc một khoảng ngày.</p>}
      {items.map((x, i) => {
        const off = !x.custom && !hasShift(x.date, saturday);
        return (
          <div key={x.date} className={cx('lv-row', off && 'off')}>
            <input type="date" className="input input-sm" value={x.date} onChange={(e) => e.target.value && !items.some((y, j) => j !== i && y.date === e.target.value) && update(i, { date: e.target.value })} />
            <span className="lv-dow">{DOW[dow(x.date)]}</span>
            <label className="lv-mode" title="Ca làm thực tế: tự nhập giờ (ca đêm, ca không đều)"><input type="checkbox" checked={!!x.custom}
              onChange={(e) => update(i, e.target.checked ? { custom: { from: '08:00', to: '12:00' }, shifts: [] } : { custom: undefined })} /> Giờ thực tế</label>
            {x.custom ? (
              <span className="lv-custom">
                <input type="time" className="input input-sm" aria-label="Từ giờ" value={x.custom.from} onChange={(e) => update(i, { custom: { ...x.custom, from: e.target.value } })} />
                <span>→</span>
                <input type="time" className="input input-sm" aria-label="Đến giờ" value={x.custom.to} onChange={(e) => update(i, { custom: { ...x.custom, to: e.target.value } })} />
                {x.custom.to && x.custom.from && x.custom.to <= x.custom.from && <small className="muted">(qua đêm)</small>}
                <small className="muted">{fmtNum(valueOf(x))} ngày</small>
              </span>
            ) : off ? <span className="muted small">Ngày không có ca — không tính</span> : (
              <div className="lv-shifts">
                {shiftsOn(x.date, saturday, shifts).map((s) => (
                  <label key={s.id} className={cx('lv-shift', x.shifts?.includes(s.id) && 'on')}>
                    <input type="checkbox" checked={!!x.shifts?.includes(s.id)}
                      onChange={(e) => update(i, { shifts: e.target.checked ? [...(x.shifts || []), s.id] : (x.shifts || []).filter((id) => id !== s.id) })} />
                    {s.name} <small>{s.start_time}–{s.end_time}</small>
                  </label>
                ))}
                <small className="muted">{valueOf(x) >= 1 ? 'Cả ngày' : `${fmtNum(valueOf(x))} ngày`}</small>
              </div>
            )}
            <button type="button" className="icon-btn" aria-label="Bỏ ngày này" onClick={() => set(items.filter((_, j) => j !== i))}><Trash2 size={14} /></button>
          </div>
        );
      })}
      <div className="lv-actions">
        {!items.length && <input type="date" className="input input-sm" aria-label="Ngày bắt đầu" onChange={(e) => addDate(e.target.value)} />}
        {items.length > 0 && <button type="button" className="btn btn-sm" onClick={() => addDate(nextShiftDay(last, saturday))}><CalendarPlus size={14} /> Thêm ngày nối tiếp</button>}
        {range ? (
          <span className="lv-range">
            <input type="date" className="input input-sm" aria-label="Từ ngày" value={range.from || ''} onChange={(e) => setRange({ ...range, from: e.target.value })} />
            <span>→</span>
            <input type="date" className="input input-sm" aria-label="Đến ngày" value={range.to || ''} min={range.from} onChange={(e) => setRange({ ...range, to: e.target.value })} />
            <button type="button" className="btn btn-sm btn-primary" onClick={addRange} disabled={!range.from || !range.to || range.to < range.from}>Thêm</button>
            <button type="button" className="btn btn-sm" onClick={() => setRange(null)}>Huỷ</button>
          </span>
        ) : <button type="button" className="btn btn-sm" onClick={() => setRange({ from: last ? nextShiftDay(last, saturday) : vnToday(), to: '' })}><CalendarRange size={14} /> Thêm khoảng ngày</button>}
        <span className="grow" />
        <b className="lv-total">Tổng: {fmtNum(total)} ngày</b>
      </div>
    </div>
  );
}

/** Tóm tắt đơn nghỉ trên trang chi tiết đề xuất: ngày × ca, số ngày, quỹ bị trừ, cảnh báo luật. */
export function LeaveSummary({ leave, shifts = [], state, onConfirm }) {
  const [note, setNote] = useState('');
  if (!leave?.items?.length) return null;
  const byId = Object.fromEntries(shifts.map((s) => [s.id, s]));
  const alloc = Object.entries(leave.alloc || {});
  return (
    <div className="lv-summary">
      <div className="lv-summary-head">
        <b>{fmtNum(leave.days)} ngày nghỉ</b>
        <span className="muted">{leave.from === leave.to ? fmtDay(leave.from) : `${fmtDay(leave.from)} → ${fmtDay(leave.to)}`}</span>
        {alloc.length > 0 && <span className="badge badge-blue">Trừ quỹ {alloc.map(([k, v]) => `${k} ${fmtNum(v)}`).join(' · ')}</span>}
        {leave.paid === false && <span className="badge badge-red">Không lương</span>}
      </div>
      <ul className="lv-days">
        {leave.items.map((i) => (
          <li key={i.date}><span>{fmtDay(i.date)}</span>
            <small className="muted">{i.custom ? 'Giờ thực tế · ' : i.shifts?.length ? `${i.shifts.map((id) => byId[id]?.name).filter(Boolean).join(', ')} · ` : 'Cả ngày · '}{dayTimes(i, shifts.filter((s) => s.active !== 0)).join(' · ')}</small>
            {i.value < 1 && <span className="badge">{fmtNum(i.value)}</span>}</li>
        ))}
      </ul>
      {leave.proxy_by && <p className="muted small">Tạo hộ bởi {leave.proxy_by.name}</p>}
      {state?.confirm_required && (
        <div className={cx('lv-confirm', state.confirmed_at && 'done')}>
          {state.confirmed_at
            ? <span><CheckCircle2 size={15} /> Nhân sự đã xác nhận{state.confirmed_by_name ? ` · ${state.confirmed_by_name}` : ''} · {String(state.confirmed_at).slice(0, 16).replace(/(\d+)-(\d+)-(\d+) /, '$3/$2/$1 ')}{state.confirm_note ? ` — ${state.confirm_note}` : ''}</span>
            : state.can_confirm ? (
              <div className="row gap-sm wrap"><input className="input input-sm grow" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ghi chú xác nhận (không bắt buộc)" />
                <button type="button" className="btn btn-sm btn-primary" onClick={() => onConfirm?.(note)}><CheckCircle2 size={14} /> Xác nhận</button></div>
            ) : <span className="muted">{state.wait_until_end ? 'Chờ nhân sự xác nhận sau khi kết thúc ngày nghỉ' : 'Chờ nhân sự xác nhận sau khi duyệt'}</span>}
        </div>
      )}
      {leave.warnings?.length > 0 && <div className="alert alert-warn small"><TriangleAlert size={14} /> Vi phạm luật nhóm (chỉ cảnh báo): {leave.warnings.join(' · ')}</div>}
    </div>
  );
}
