import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { BellRing, BookOpen, CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Download, List, Lock, Plus, Search, UserPlus } from 'lucide-react';
import { api } from '../api.js';
import { useApp, useFetch, useToast } from '../context.jsx';
import { Avatar, Spinner, Empty, Dropdown, Modal, Field, UserPicker, Pagination } from '../components/ui.jsx';
import { cx } from '../utils.js';
import { fmtDay, fmtNum } from './LeavePicker.jsx';
import { LedgerModal } from './Timeoff.jsx';
import { useTimeoffMeta, GroupMark, groupColor, STAGE } from './timeoffMeta.jsx';

/** Giờ của ca: "8:00-12:00 · 13:00-17:00"; không chọn ca = "Cả ngày". */
function shiftText(item, shifts) {
  if (item?.custom) return `${item.custom.from.replace(/^0/, '')}-${item.custom.to.replace(/^0/, '')}`;
  if (!item?.shifts?.length) return 'Cả ngày';
  return item.shifts.map((id) => shifts.find((s) => s.id === id)).filter(Boolean).map((s) => `${s.start_time.replace(/^0/, '')}-${s.end_time.replace(/^0/, '')}`).join(' · ');
}

/** Nút "Tạo đề xuất ▾": nhóm theo loại phép, kèm Tạo hộ / Xuất Excel cho quản lý. */
function CreateMenu({ groups, onProxy, exportUrl, admin }) {
  const byType = [];
  for (const g of groups) {
    const k = g.type_name || 'Khác';
    if (!byType.length || byType[byType.length - 1].k !== k) byType.push({ k, items: [] });
    byType[byType.length - 1].items.push(g);
  }
  return (
    <Dropdown align="right" width={300} trigger={(o, t) => <button className="btn btn-primary" onClick={t}><Plus size={15} /> Tạo đề xuất <ChevronDown size={14} /></button>}>
      {(close) => (
        <>
          {byType.map((t) => (
            <div key={t.k}>
              <div className="lv-menu-label">{t.k.toUpperCase()}</div>
              {t.items.map((g) => <Link key={g.id} className="menu-item" to={`/request/new?group_id=${g.id}`} onClick={close}><GroupMark name={g.name} color={groupColor(g)} size={18} /> {g.name}</Link>)}
            </div>
          ))}
          {(onProxy || exportUrl) && <div className="menu-sep" />}
          {onProxy && <button type="button" className="menu-item" onClick={() => { close(); onProxy(); }}><UserPlus size={15} /> Tạo hộ đề xuất</button>}
          {exportUrl && (
            <>
              <a className="menu-item" href={exportUrl('request')} onClick={close}><Download size={15} /> Xuất Excel theo đơn</a>
              <a className="menu-item" href={exportUrl('shift')} onClick={close}><Download size={15} /> Xuất Excel theo ca</a>
              {admin && <a className="menu-item" href={exportUrl('summary')} onClick={close}><Download size={15} /> Xuất tổng hợp ngày nghỉ</a>}
            </>
          )}
        </>
      )}
    </Dropdown>
  );
}

function ProxyModal({ groups, onClose }) {
  const { users, user } = useApp();
  const navigate = useNavigate();
  const [who, setWho] = useState(null);
  const [gid, setGid] = useState(groups[0]?.id || '');
  return (
    <Modal title="Tạo hộ đề xuất nghỉ" onClose={onClose} width={480}
      footer={<><button className="btn" onClick={onClose}>Huỷ</button>
        <button className="btn btn-primary" disabled={!who || !gid} onClick={() => navigate(`/request/new?group_id=${gid}&on_behalf_of=${who}`)}>Tiếp tục</button></>}>
      <div className="form-grid one">
        <Field label="Nhân sự" required hint="Nhân sự (HR) tạo hộ cho mọi người; quản lý tạo hộ cho người mình quản lý nếu nhóm cho phép">
          <UserPicker users={users.filter((u) => u.id !== user.id)} value={who} onChange={setWho} placeholder="Chọn nhân sự" />
        </Field>
        <Field label="Nhóm nghỉ" required>
          <select className="input" value={gid} onChange={(e) => setGid(Number(e.target.value))}>{groups.map((g) => <option key={g.id} value={g.id}>{g.type_name ? `${g.type_name} › ` : ''}{g.name}</option>)}</select>
        </Field>
      </div>
    </Modal>
  );
}

function LocksModal({ onClose }) {
  const toast = useToast();
  const [locks, reload] = useFetch(() => api.get('/timeoff/locks'), []);
  const [month, setMonth] = useState(() => { const d = new Date(); d.setMonth(d.getMonth() - 1); return d.toISOString().slice(0, 7); });
  const act = async (fn, msg) => { try { await fn(); toast(msg); reload(); } catch (e) { toast(e.message, 'error'); } };
  return (
    <Modal title="Khoá đề xuất theo kỳ chốt công" onClose={onClose} width={480}>
      <p className="muted small">Kỳ đã khoá: không tạo, sửa, duyệt hay huỷ đơn nghỉ có ngày nghỉ trong kỳ.</p>
      <div className="row gap-sm"><input className="input" type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
        <button className="btn btn-primary" onClick={() => act(() => api.post('/timeoff/locks', { month }), `Đã khoá kỳ ${month}`)}><Lock size={14} /> Khoá</button></div>
      <ul className="to-locks">
        {(locks || []).map((l) => (
          <li key={l.month}><b>{l.month.slice(5)}/{l.month.slice(0, 4)}</b><small className="muted">{l.by_name} · {String(l.locked_at).slice(0, 10).split('-').reverse().join('/')}</small>
            <button className="btn btn-sm" onClick={() => act(() => api.del(`/timeoff/locks/${l.month}`), 'Đã mở khoá')}>Mở khoá</button></li>
        ))}
        {locks && !locks.length && <li className="muted">Chưa khoá kỳ nào.</li>}
      </ul>
    </Modal>
  );
}

const ROLES = [
  ['all', 'Tất cả'], ['to_me', 'Gửi đến tôi'], ['mine', 'Gửi đi bởi tôi'], ['confirm', 'Xác nhận bởi tôi', 'hr'], ['following', 'Đang theo dõi'], ['managed', 'Nhân sự tôi quản lý'],
];
const STATUSES = [
  ['', 'Tất cả'], ['my_turn', 'Đến lượt duyệt'], ['overdue', 'Quá hạn duyệt'], ['pending', 'Đang chờ duyệt'], ['approved', 'Đã phê duyệt'],
  ['to_confirm', 'Đang chờ xác nhận'], ['confirmed', 'Đã xác nhận'], ['rejected', 'Đã từ chối'], ['cancelled', 'Đã huỷ'],
];

/** Cột phải: bộ lọc vai trò / trạng thái / nhóm / người tạo / ngày (như Base Timeoff). */
function FilterPanel({ f, set, counts, isHr, groups, all }) {
  const { users } = useApp();
  const [open, setOpen] = useState(false);
  const baseRole = all ? 'all' : 'mine';
  const active = [f.role !== baseRole, f.status, f.group_id, f.user_id, f.from || f.to].filter(Boolean).length;
  const Opt = ({ k, v, label, n }) => (
    <button type="button" className={cx('to-opt', f[k] === v && 'on')} onClick={() => set({ [k]: v, page: 1 })}>
      <span>{label}</span>{n ? <small>{n}</small> : null}
    </button>
  );
  return (
    <aside className={cx('to-filters', open && 'open')}>
      <button type="button" className="btn btn-sm to-filters-toggle" onClick={() => setOpen(!open)}>Bộ lọc{active ? ` (${active})` : ''} <ChevronDown size={14} /></button>
      <h4>VAI TRÒ</h4>
      {ROLES.filter((r) => r[2] !== 'hr' || isHr).map(([v, label]) => <Opt key={v} k="role" v={v} label={label} />)}
      <h4>TRẠNG THÁI</h4>
      {STATUSES.map(([v, label]) => <Opt key={v} k="status" v={v} label={label} n={v ? counts?.[v] : null} />)}
      <h4>NHÓM</h4>
      <select className="input input-sm" value={f.group_id || ''} onChange={(e) => set({ group_id: e.target.value, page: 1 })}>
        <option value="">Tất cả nhóm</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
      </select>
      {all && (<><h4>TẠO BỞI</h4>
        <UserPicker users={users} value={f.user_id ? Number(f.user_id) : null} onChange={(v) => set({ user_id: v || '', page: 1 })} placeholder="Tất cả nhân sự" /></>)}
      <h4>NGÀY NGHỈ</h4>
      <div className="to-range">
        <input className="input input-sm" type="date" aria-label="Từ ngày" value={f.from || ''} onChange={(e) => set({ from: e.target.value, page: 1 })} />
        <input className="input input-sm" type="date" aria-label="Đến ngày" value={f.to || ''} onChange={(e) => set({ to: e.target.value, page: 1 })} />
      </div>
      {active > 0 && (
        <button type="button" className="btn btn-sm mt" onClick={() => set({ role: baseRole, status: '', group_id: '', user_id: '', from: '', to: '', page: 1 })}>Xoá bộ lọc</button>
      )}
    </aside>
  );
}

/** Một dòng đơn nghỉ: tiêu đề + nhóm · người tạo · ngày và ca (huy hiệu số ngày) · trạng thái. */
function LeaveRow({ x, shifts }) {
  const first = x.items[0];
  const [label, cls] = STAGE[x.stage] || [x.status, ''];
  return (
    <Link to={`/request/${x.id}`} className={cx('to-row', cls)}>
      <div className="to-row-title">
        <b>{x.title}</b>
        <small className="muted"><i className="lv-dot" style={{ background: x.color_type || 'var(--muted)' }} /> {x.group_name}{x.proxy_by ? ` · tạo hộ bởi ${x.proxy_by.name}` : ''}</small>
      </div>
      <div className="to-row-user"><Avatar name={x.name} color={x.color} size={28} /><span><b>{x.name}</b><small className="muted block">{x.user_title || x.department_name || ''}</small></span></div>
      <div className="to-row-when">
        <span>{x.from === x.to ? fmtDay(x.from) : `${fmtDay(x.from).slice(0, -5)} → ${fmtDay(x.to)}`}</span>
        <small className="muted">{x.items.length === 1 ? shiftText(first, shifts) : `${x.items.length} ngày có ca`}</small>
        {x.days > 1 && <span className="to-days" title={`${fmtNum(x.days)} ngày`}>{fmtNum(x.days)}</span>}
      </div>
      <div className="to-row-status">
        <span className={cx('to-status', cls)}>{label}</span>
        {x.my_turn && <small className="text-orange">Đến lượt bạn duyệt</small>}
        {x.overdue && <small className="text-red">Quá hạn duyệt</small>}
        {x.warnings?.length > 0 && <small className="text-orange" title={x.warnings.join(' · ')}>⚠ Cảnh báo luật</small>}
      </div>
    </Link>
  );
}

/** Lịch biểu: các đơn trong tháng của danh sách đang lọc. */
function ScheduleView({ items }) {
  const [month, setMonth] = useState(() => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 7));
  const [y, m] = month.split('-').map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const pad = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
  const shift = (d) => { const t = new Date(Date.UTC(y, m - 1 + d, 1)); setMonth(t.toISOString().slice(0, 7)); };
  return (
    <div>
      <div className="row gap-sm mb"><button className="icon-btn" onClick={() => shift(-1)} aria-label="Tháng trước"><ChevronLeft size={16} /></button>
        <b>Tháng {m}/{y}</b><button className="icon-btn" onClick={() => shift(1)} aria-label="Tháng sau"><ChevronRight size={16} /></button></div>
      <div className="cal-grid tall">
        {['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'].map((d) => <div key={d} className="cal-head">{d}</div>)}
        {Array.from({ length: pad }).map((_, i) => <div key={`p${i}`} className="cal-cell empty" />)}
        {Array.from({ length: days }).map((_, i) => {
          const date = `${month}-${String(i + 1).padStart(2, '0')}`;
          const list = items.filter((x) => x.items.some((it) => it.date === date));
          return (
            <div key={date} className="cal-cell"><span className="cal-day">{i + 1}</span>
              {list.slice(0, 3).map((x) => <Link key={x.id} to={`/request/${x.id}`} className={cx('cal-chip', STAGE[x.stage]?.[1])} title={`${x.name} · ${x.group_name}`}>{x.name}</Link>)}
              {list.length > 3 && <small className="muted">+{list.length - 3}</small>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function useQueryState(defaults) {
  const [params, setParams] = useSearchParams();
  const f = { ...defaults, ...Object.fromEntries(params.entries()) };
  const set = (patch) => {
    const next = { ...f, ...patch };
    setParams(Object.fromEntries(Object.entries(next).filter(([k, v]) => v !== '' && v != null && !(k in defaults && String(defaults[k]) === String(v)))), { replace: true });
  };
  return [f, set];
}

/** Trang chủ (của tôi) và Tất cả đề xuất: danh sách | lịch biểu + bộ lọc bên phải. */
function LeaveListPage({ all }) {
  const { user } = useApp();
  const toast = useToast();
  const meta = useTimeoffMeta();
  const [f, set] = useQueryState({ role: all ? 'all' : 'mine', status: '', page: 1, view: 'list', q: '' });
  const query = { role: f.role, status: f.status, group_id: f.group_id, user_id: f.user_id, from: f.from, to: f.to, q: f.q, page: f.page };
  const key = JSON.stringify(query);
  const [data, , loading, error] = useFetch(() => api.get('/timeoff/requests', f.view === 'schedule' ? { ...query, all: 1, page: 1 } : query), [key, f.view]);
  const [summary] = useFetch(() => (all ? Promise.resolve(null) : api.get('/timeoff/summary')), [all]);
  const [proxy, setProxy] = useState(false);
  const [locks, setLocks] = useState(false);
  const [ledger, setLedger] = useState(false);
  const canManage = meta.is_hr || user.role === 'admin';
  const exportUrl = (kind) => api.url('/timeoff/export', { ...query, kind, page: undefined });
  const remind = async (kind) => {
    try { const r = await api.post('/timeoff/remind', { kind }); toast(r.requests ? `Đã nhắc ${r.people} người · ${r.requests} đơn` : 'Không có đơn nào cần nhắc'); } catch (e) { toast(e.message, 'error'); }
  };
  return (
    <div className="page to-page">
      <div className="page-head">
        <h1>{all ? 'Tất cả đề xuất' : 'Danh sách đề xuất'}</h1>
        <div className="row gap-sm wrap">
          <div className="ww-search"><Search size={14} /><input value={f.q} onChange={(e) => set({ q: e.target.value, page: 1 })} placeholder="Tìm đề xuất, nhân sự" /></div>
          {canManage && all && (
            <Dropdown align="right" width={240} trigger={(o, t) => <button className="btn" onClick={t}><BellRing size={15} /> Tiện ích <ChevronDown size={14} /></button>}>
              {(close) => (<>
                <button type="button" className="menu-item" onClick={() => { close(); remind('approve'); }}><BellRing size={15} /> Nhắc phê duyệt đề xuất</button>
                <button type="button" className="menu-item" onClick={() => { close(); remind('confirm'); }}><BellRing size={15} /> Nhắc xác nhận đề xuất</button>
                {user.role === 'admin' && <button type="button" className="menu-item" onClick={() => { close(); setLocks(true); }}><Lock size={15} /> Khoá đề xuất</button>}
              </>)}
            </Dropdown>
          )}
          {!all && <button className="btn" onClick={() => setLedger(true)}><BookOpen size={15} /> Sổ quỹ</button>}
          <CreateMenu groups={meta.groups || []} admin={canManage} onProxy={all || canManage ? () => setProxy(true) : null} exportUrl={all ? exportUrl : null} />
        </div>
      </div>

      {!all && summary && (
        <div className="to-stats">
          <div className="to-stat"><b className="text-green">{fmtNum(summary.available)}</b><span>SỐ NGÀY PHÉP</span><small>Có thể tiếp tục đề xuất</small></div>
          <div className="to-stat"><b>{summary.cycle.approved}</b><span>SỐ ĐỀ XUẤT ĐÃ DUYỆT</span><small>Trong chu kỳ tháng này</small></div>
          {summary.funds.map((x) => (
            <div key={x.code} className="to-stat" title={`Cấp ${fmtNum(x.total)} · đã dùng ${fmtNum(x.used)} · chờ duyệt ${fmtNum(x.pending)}`}>
              <b className={x.remaining < 0 ? 'text-red' : ''}>{fmtNum(x.remaining)}</b><span>{x.name.toUpperCase()}</span><small>đã dùng {fmtNum(x.used)} / {fmtNum(x.total)}</small>
            </div>
          ))}
        </div>
      )}

      <div className="to-layout">
        <div className="card to-main">
          <div className="to-tabs">
            <button type="button" className={cx('tab', f.view !== 'schedule' && 'active')} onClick={() => set({ view: 'list' })}><List size={14} /> DANH SÁCH</button>
            <button type="button" className={cx('tab', f.view === 'schedule' && 'active')} onClick={() => set({ view: 'schedule' })}><CalendarDays size={14} /> LỊCH BIỂU</button>
          </div>
          {error ? <div className="alert alert-error">{error.message}</div> : loading && !data ? <Spinner /> : f.view === 'schedule' ? <ScheduleView items={data.items} /> : (
            <>
              {!data.items.length ? <Empty title="Không có đề xuất nào" /> : (
                <div className="to-list">{data.items.map((x) => <LeaveRow key={x.id} x={x} shifts={meta.shifts || []} />)}</div>
              )}
              <div className="to-foot">
                <Pagination page={data.page} total={data.filtered} limit={data.limit} onChange={(p) => set({ page: p })} />
              </div>
            </>
          )}
        </div>
        <FilterPanel f={f} set={set} counts={data?.counts} isHr={meta.is_hr} groups={meta.groups || []} all={all} />
      </div>
      {proxy && <ProxyModal groups={meta.groups || []} onClose={() => setProxy(false)} />}
      {locks && <LocksModal onClose={() => setLocks(false)} />}
      {ledger && <LedgerModal uid={user.id} year={new Date().getFullYear()} onClose={() => setLedger(false)} />}
    </div>
  );
}

export const TimeoffHome = () => <LeaveListPage />;
export const TimeoffAll = () => <LeaveListPage all />;

// ---------------------------------------------------------------- Tổng quan: lưới nhân sự × ngày
const DOW_EN = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
export function TimeoffOverview() {
  const meta = useTimeoffMeta();
  const { users } = useApp();
  const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  const [month, setMonth] = useState(today.slice(0, 7));
  const [scope, setScope] = useState('all');
  const [gid, setGid] = useState('');
  const [everyone, setEveryone] = useState(false);
  const [page, setPage] = useState(1);
  const [y, m] = month.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const from = `${month}-01`;
  const to = `${month}-${String(last).padStart(2, '0')}`;
  const [data, , loading] = useFetch(() => api.get('/timeoff/requests', { all: 1, from, to, role: scope === 'managed' ? 'managed' : 'all', group_id: gid || undefined }), [from, scope, gid]);
  const dates = Array.from({ length: last }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
  const rows = useMemo(() => {
    const by = new Map();
    for (const x of data?.items || []) {
      if (x.stage === 'cancelled') continue;
      if (!by.has(x.user_id)) by.set(x.user_id, { id: x.user_id, name: x.name, color: x.color, title: x.user_title, list: [] });
      by.get(x.user_id).list.push(x);
    }
    if (everyone && scope === 'all') for (const u of users) if (!by.has(u.id)) by.set(u.id, { id: u.id, name: u.name, color: u.color, title: u.title, list: [] });
    return [...by.values()].sort((a, b) => a.name.localeCompare(b.name, 'vi'));
  }, [data, everyone, scope, users]);
  useEffect(() => setPage(1), [month, scope, gid, everyone]);
  const shown = rows.slice((page - 1) * 40, page * 40);
  const go = (d) => { const t = new Date(Date.UTC(y, m - 1 + d, 1)); setMonth(t.toISOString().slice(0, 7)); };
  return (
    <div className="page to-page">
      <div className="page-head">
        <h1 className="row gap-sm"><button className="icon-btn" onClick={() => go(-1)} aria-label="Tháng trước"><ChevronLeft size={18} /></button>
          Tổng quan · Tháng {m}/{y} <small className="muted">01/{String(m).padStart(2, '0')} - {last}/{String(m).padStart(2, '0')}/{String(y).slice(2)}</small>
          <button className="icon-btn" onClick={() => go(1)} aria-label="Tháng sau"><ChevronRight size={18} /></button></h1>
        <div className="row gap-sm wrap">
          <a className="btn" href={api.url('/timeoff/export', { kind: 'shift', from, to, role: scope === 'managed' ? 'managed' : 'all', group_id: gid || undefined })}><Download size={15} /> Xuất Excel</a>
        </div>
      </div>
      <div className="toolbar wrap">
        <select className="input input-sm" value={scope} onChange={(e) => setScope(e.target.value)} aria-label="Phạm vi nhân sự"><option value="all">Tất cả nhân sự</option><option value="managed">Nhân sự tôi quản lý</option></select>
        <select className="input input-sm" value={gid} onChange={(e) => setGid(e.target.value)} aria-label="Nhóm"><option value="">Tất cả nhóm</option>{(meta.groups || []).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select>
        {meta.is_hr && scope === 'all' && <label className="check"><input type="checkbox" checked={everyone} onChange={(e) => setEveryone(e.target.checked)} /> Hiện cả nhân sự không nghỉ</label>}
        <span className="grow" />
        <span className="to-legend">{['pending', 'approved', 'confirmed', 'rejected', 'cancelled'].map((s) => <span key={s} className={cx('to-status', STAGE[s][1])}>{STAGE[s][0]}</span>)}</span>
      </div>
      {loading && !data ? <Spinner /> : (
        <div className="card to-grid-wrap">
          <table className="to-grid">
            <thead><tr><th className="to-grid-name">Nhân sự</th>{dates.map((d) => {
              const dw = new Date(`${d}T00:00:00Z`).getUTCDay();
              return <th key={d} className={cx(dw === 0 && 'sun', d === today && 'today')}><small>{DOW_EN[dw]}</small><span>{d.slice(8)}/{d.slice(5, 7)}</span></th>;
            })}</tr></thead>
            <tbody>{shown.map((u) => (
              <tr key={u.id}>
                <td className="to-grid-name"><Link to={`/timeoff/all?user_id=${u.id}`} className="row gap-sm"><Avatar name={u.name} color={u.color} size={24} /><span><b>{u.name}</b><small className="muted block">{u.title || ''}</small></span></Link></td>
                {dates.map((d) => {
                  const hits = u.list.flatMap((x) => x.items.filter((it) => it.date === d).map((it) => ({ x, it })));
                  return (
                    <td key={d} className={cx(d === today && 'today')}>
                      {hits.map(({ x, it }) => (
                        <Link key={x.id} to={`/request/${x.id}`} className={cx('to-cell', STAGE[x.stage]?.[1])} title={`${x.group_name} · ${STAGE[x.stage]?.[0]}`}>{shiftText(it, meta.shifts || [])}</Link>
                      ))}
                    </td>
                  );
                })}
              </tr>))}
              {!shown.length && <tr><td colSpan={dates.length + 1}><Empty title="Không có ai nghỉ trong tháng" /></td></tr>}
            </tbody>
          </table>
          {rows.length > 40 && <div className="to-foot"><Pagination page={page} total={rows.length} limit={40} onChange={setPage} /></div>}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Báo cáo (Base Timeoff › Báo cáo / Thống kê)
const REPORT_TABS = [['overview', 'Tổng quan'], ['type', 'Theo loại'], ['group', 'Theo nhóm'], ['user', 'Theo nhân sự']];
function ReportTable({ rows, first, extra }) {
  const max = Math.max(1, ...rows.map((r) => r.days));
  if (!rows.length) return <Empty title="Không có đề xuất nghỉ trong khoảng này" />;
  return (
    <div className="table-wrap"><table className="table to-report">
      <thead><tr><th>{first}</th>{extra && <th>{extra[0]}</th>}<th className="num">Đề xuất</th><th className="num">Đã duyệt</th><th className="num">Chờ duyệt</th><th className="num">Từ chối / huỷ</th>
        <th className="num">Số người</th><th style={{ minWidth: 200 }}>Số ngày nghỉ</th><th className="num">Có lương</th><th className="num">Không lương</th></tr></thead>
      <tbody>{rows.map((r) => (
        <tr key={r.key}>
          <td><span className="row gap-xs">{r.color && <i className="lv-dot" style={{ background: r.color }} />}<b>{r.label}</b></span></td>
          {extra && <td className="muted">{r[extra[1]] || '—'}</td>}
          <td className="num">{r.requests}</td><td className="num">{r.approved}</td><td className="num">{r.pending}</td><td className="num">{r.rejected}</td><td className="num">{r.people}</td>
          <td><div className="to-bar"><span style={{ width: `${(r.days / max) * 100}%`, background: r.color || 'var(--blue)' }} /><b>{fmtNum(r.days)}</b></div></td>
          <td className="num">{fmtNum(r.paid)}</td><td className="num">{r.unpaid ? fmtNum(r.unpaid) : '—'}</td>
        </tr>))}</tbody>
    </table></div>
  );
}

export function TimeoffReports() {
  const meta = useTimeoffMeta();
  const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  const [tab, setTab] = useState('overview');
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [gid, setGid] = useState('');
  const [scope, setScope] = useState('all');
  const [data, , loading, error] = useFetch(() => api.get('/timeoff/report', { from, to, group_id: gid || undefined, role: scope }), [from, to, gid, scope]);
  const preset = (k) => {
    const d = new Date(`${today}T00:00:00Z`);
    if (k === 'month') { setFrom(`${today.slice(0, 7)}-01`); setTo(today); }
    if (k === 'last') {
      setFrom(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)).toISOString().slice(0, 10));
      setTo(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 0)).toISOString().slice(0, 10));
    }
    if (k === 'year') { setFrom(`${today.slice(0, 4)}-01-01`); setTo(today); }
  };
  const days = data ? Object.entries(data.by_day).sort() : [];
  const dayMax = Math.max(1, ...days.map(([, v]) => v));
  return (
    <div className="page to-page">
      <div className="page-head"><h1>Báo cáo đề xuất nghỉ</h1>
        <a className="btn" href={api.url('/timeoff/export', { kind: 'summary', from, to, group_id: gid || undefined, role: scope })}><Download size={15} /> Xuất tổng hợp ngày nghỉ</a></div>
      <div className="toolbar wrap">
        <input className="input input-sm" type="date" aria-label="Từ ngày" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} />
        <span>→</span>
        <input className="input input-sm" type="date" aria-label="Đến ngày" value={to} onChange={(e) => e.target.value && setTo(e.target.value)} />
        <button className="btn btn-sm" onClick={() => preset('month')}>Tháng này</button>
        <button className="btn btn-sm" onClick={() => preset('last')}>Tháng trước</button>
        <button className="btn btn-sm" onClick={() => preset('year')}>Năm nay</button>
        <select className="input input-sm" value={gid} onChange={(e) => setGid(e.target.value)} aria-label="Nhóm"><option value="">Tất cả nhóm</option>{(meta.groups || []).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select>
        <select className="input input-sm" value={scope} onChange={(e) => setScope(e.target.value)} aria-label="Phạm vi"><option value="all">Tất cả (trong phạm vi được xem)</option><option value="managed">Nhân sự tôi quản lý</option></select>
      </div>
      <div className="to-tabs card-tabs">{REPORT_TABS.map(([k, l]) => <button key={k} type="button" className={cx('tab', tab === k && 'active')} onClick={() => setTab(k)}>{l.toUpperCase()}</button>)}</div>
      {error ? <div className="alert alert-error">{error.message}</div> : loading && !data ? <Spinner /> : (
        <div className="card">
          {tab === 'overview' && (
            <>
              <div className="to-stats">
                <div className="to-stat"><b>{data.total.requests}</b><span>ĐỀ XUẤT</span><small>đã duyệt {data.total.approved} · chờ {data.total.pending} · từ chối/huỷ {data.total.rejected}</small></div>
                <div className="to-stat"><b className="text-blue">{fmtNum(data.total.days)}</b><span>NGÀY NGHỈ ĐÃ DUYỆT</span><small>{data.total.people} nhân sự</small></div>
                <div className="to-stat"><b className="text-green">{fmtNum(data.total.paid)}</b><span>CÓ LƯƠNG</span><small>tính vào ngày công</small></div>
                <div className="to-stat"><b className="text-red">{fmtNum(data.total.unpaid)}</b><span>KHÔNG LƯƠNG</span><small>trừ khi tính lương</small></div>
              </div>
              <h4 className="mt">Ngày nghỉ theo ngày</h4>
              {!days.length ? <Empty title="Không có ngày nghỉ đã duyệt" /> : (
                <div className="to-daychart" role="img" aria-label="Số ngày nghỉ theo ngày">
                  {days.map(([d, v]) => <div key={d} className="to-daycol" title={`${d.split('-').reverse().join('/')}: ${fmtNum(v)} ngày`}><span style={{ height: `${(v / dayMax) * 100}%` }} /><small>{d.slice(8)}</small></div>)}
                </div>
              )}
              <h4 className="mt">Theo loại phép</h4>
              <ReportTable rows={data.by_type} first="Loại phép" />
            </>
          )}
          {tab === 'type' && <ReportTable rows={data.by_type} first="Loại phép" />}
          {tab === 'group' && <ReportTable rows={data.by_group} first="Nhóm nghỉ" extra={['Loại phép', 'type']} />}
          {tab === 'user' && <ReportTable rows={data.by_user} first="Nhân sự" extra={['Phòng ban', 'department']} />}
        </div>
      )}
    </div>
  );
}
