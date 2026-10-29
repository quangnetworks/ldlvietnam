import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { BookOpen, ChevronDown, Pencil, Plus, Save, Search, SlidersHorizontal, Trash2 } from 'lucide-react';
import { api } from '../api.js';
import { useApp, useFetch, useToast } from '../context.jsx';
import { Avatar, Spinner, Field, Empty, FilterSelect, useShowMore, foldVi, Dropdown, Modal, Tabs } from '../components/ui.jsx';
import { cx } from '../utils.js';
import { MonthNav, vnMonth } from './Checkin.jsx';
import { fmtDay, fmtNum } from './LeavePicker.jsx';

const REQ_STATUS = {
  approved: ['Đã duyệt', 'badge-green'], pending: ['Chờ duyệt', 'badge-orange'], rejected: ['Đã từ chối', 'badge-red'],
  returned: ['Đã trả lại', 'badge-red'], cancelled: ['Đã huỷ', 'badge'],
};
const SESSION = { am: 'buổi sáng', pm: 'buổi chiều' };
const thisYear = new Date().getFullYear();

/** Ngày nghỉ của một đơn: "T5 29/10/2026 · buổi sáng" hoặc "T2 02/11 → T4 04/11/2026". */
function leaveWhen(r) {
  if (r.from === r.to) return `${fmtDay(r.from)}${SESSION[r.session] ? ` · ${SESSION[r.session]}` : ''}`;
  return `${fmtDay(r.from).slice(0, -5)} → ${fmtDay(r.to)}`;
}
const TypeDot = ({ color }) => <i className="lv-dot" style={{ background: color || 'var(--muted)' }} />;

/** Nút "Tạo đề xuất nghỉ" — danh sách nhóm nghỉ theo loại phép. */
function NewLeaveButton({ groups }) {
  if (!groups?.length) return null;
  const byType = [];
  for (const g of groups) {
    const k = g.type_name || 'Khác';
    if (!byType.length || byType[byType.length - 1].k !== k) byType.push({ k, items: [] });
    byType[byType.length - 1].items.push(g);
  }
  return (
    <Dropdown align="right" width={300} trigger={(o, t) => <button className="btn btn-primary" onClick={t}><Plus size={15} /> Tạo đề xuất <ChevronDown size={14} /></button>}>
      {byType.map((t) => (
        <div key={t.k}>
          <div className="lv-menu-label">{t.k.toUpperCase()}</div>
          {t.items.map((g) => (
            <Link key={g.id} className="menu-item" to={`/request/new?group_id=${g.id}`}><TypeDot color={g.color || g.type_color} /> {g.name}</Link>
          ))}
        </div>
      ))}
    </Dropdown>
  );
}

export function TimeoffHome() {
  const { user, users } = useApp();
  const [params] = useSearchParams();
  const uid = Number(params.get('user_id')) || user.id;
  const [year, setYear] = useState(thisYear);
  const [tab, setTab] = useState('all');
  const [ledger, setLedger] = useState(false);
  const [data, , loading, error] = useFetch(() => api.get('/timeoff/summary', { user_id: uid, year }), [uid, year]);
  const other = uid !== user.id ? users.find((u) => u.id === uid) : null;
  if (error) return <div className="page"><div className="alert alert-error">{error.message}</div></div>;
  const records = (data?.records || []).filter((r) => tab === 'all' || (tab === 'other' ? !['pending', 'approved'].includes(r.status) : r.status === tab));
  const count = (s) => (data?.records || []).filter((r) => r.status === s).length;
  return (
    <div className="page">
      <div className="page-head">
        <h1 className="row gap-sm">{other && <Avatar name={other.name} color={other.color} size={32} />}{other ? `Nghỉ phép · ${other.name}` : 'Nghỉ phép của tôi'}</h1>
        <div className="row gap-sm">
          <FilterSelect value={year} onChange={setYear} options={[0, 1, 2].map((i) => ({ value: thisYear - i, label: `Năm ${thisYear - i}` }))} />
          <button className="btn" onClick={() => setLedger(true)}><BookOpen size={15} /> Sổ quỹ</button>
          {!other && <NewLeaveButton groups={data?.groups} />}
        </div>
      </div>
      {loading && !data ? <Spinner /> : (
        <>
          {!data.groups.length && <div className="alert alert-info">Chưa có nhóm nghỉ nào. Quản trị viên vào Timeoff › Cài đặt để tạo.</div>}
          <div className="stat-row">
            <div className="stat-tile"><div className="stat-label">Còn có thể đề xuất</div><div className="stat-value text-green">{fmtNum(data.available)}</div><small className="muted">ngày, đã trừ đơn chờ duyệt</small></div>
            <div className="stat-tile"><div className="stat-label">Đã duyệt trong chu kỳ</div><div className="stat-value">{data.cycle.approved}</div><small className="muted">{fmtDay(data.cycle.start).slice(3)} – {fmtDay(data.cycle.end).slice(3)}</small></div>
            {data.funds.map((f) => (
              <div key={f.code} className="stat-tile" title={`Cấp ${fmtNum(f.granted)} · điều chỉnh ${fmtNum(f.adjusted)} · đã dùng ${fmtNum(f.used)} · chờ duyệt ${fmtNum(f.pending)}`}>
                <div className="stat-label">{f.name} {data.year}</div>
                <div className={cx('stat-value', f.remaining < 0 && 'text-red')}>{fmtNum(f.remaining)}<small className="muted"> / {fmtNum(f.total)}</small></div>
                <small className="muted">đã dùng {fmtNum(f.used)}{f.pending ? ` · chờ ${fmtNum(f.pending)}` : ''}</small>
              </div>
            ))}
          </div>
          <div className="card">
            <Tabs value={tab} onChange={setTab} tabs={[
              { value: 'all', label: `Tất cả (${data.records.length})` }, { value: 'pending', label: `Chờ duyệt (${count('pending')})` },
              { value: 'approved', label: `Đã duyệt (${count('approved')})` }, { value: 'other', label: 'Từ chối / huỷ' },
            ]} />
            {!records.length ? <Empty title="Chưa có đơn nghỉ nào" /> : (
              <div className="table-wrap"><table className="table">
                <thead><tr><th>Đề xuất</th><th>Nhóm</th><th>Ngày nghỉ</th><th className="num">Số ngày</th><th>Trừ quỹ</th><th>Trạng thái</th></tr></thead>
                <tbody>{records.map((r) => (
                  <tr key={r.id}>
                    <td><Link className="link" to={`/request/${r.id}`}>{r.title}</Link>{r.reason && <small className="muted block">{r.reason}</small>}
                      {r.warnings?.length > 0 && <small className="text-orange block">⚠ {r.warnings.join(' · ')}</small>}</td>
                    <td><span className="row gap-xs"><TypeDot color={r.color_type} />{r.group_name}</span>{!r.paid && <small className="text-red block">Không lương</small>}</td>
                    <td>{leaveWhen(r)}{r.items.length > 1 && r.items.some((i) => i.value < 1) && <small className="muted block">{r.items.filter((i) => i.value < 1).length} ngày nghỉ nửa ca</small>}</td>
                    <td className="num"><span className="badge">{fmtNum(r.days)}</span></td>
                    <td>{Object.entries(r.alloc).map(([k, v]) => `${k} ${fmtNum(v)}`).join(' · ') || '—'}</td>
                    <td><span className={cx('badge', REQ_STATUS[r.status]?.[1])}>{REQ_STATUS[r.status]?.[0] || r.status}</span></td>
                  </tr>))}</tbody>
              </table></div>
            )}
          </div>
        </>
      )}
      {ledger && <LedgerModal uid={uid} year={year} onClose={() => setLedger(false)} />}
    </div>
  );
}

const LEDGER_KIND = { grant: 'Cấp đầu năm', adjust: 'Điều chỉnh', request: 'Đơn nghỉ đã duyệt' };
function LedgerModal({ uid, year, onClose }) {
  const [data] = useFetch(() => api.get('/timeoff/ledger', { user_id: uid, year }), [uid, year]);
  return (
    <Modal title={`Sổ quỹ ngày nghỉ ${year}`} onClose={onClose} width={720}>
      {!data ? <Spinner /> : !data.items.length ? <Empty title="Chưa có phát sinh" /> : (
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Ngày</th><th>Quỹ</th><th>Loại</th><th className="num">+/−</th><th>Ghi chú</th></tr></thead>
          <tbody>{data.items.map((x, i) => (
            <tr key={`${x.kind}${x.id || x.request_id}${x.code}${i}`}>
              <td>{String(x.created_at).slice(0, 10).split('-').reverse().join('/')}</td><td>{x.code}</td><td>{LEDGER_KIND[x.kind] || x.kind}</td>
              <td className={cx('num', x.delta < 0 ? 'text-red' : 'text-green')}>{x.delta > 0 ? '+' : ''}{fmtNum(x.delta)}</td>
              <td>{x.request_id ? <Link className="link" to={`/request/${x.request_id}`}>{x.note}</Link> : x.note}{x.by_name && <small className="muted block">{x.by_name}</small>}</td>
            </tr>))}</tbody>
        </table></div>
      )}
    </Modal>
  );
}

export function TimeoffCalendar() {
  const [month, setMonth] = useState(vnMonth());
  const [data, , loading] = useFetch(() => api.get('/timeoff/calendar', { month }), [month]);
  const [y, m] = month.split('-').map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const pad = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
  const onDay = (date) => (data?.items || []).map((x) => ({ x, it: x.items.find((i) => i.date === date) })).filter((h) => h.it);
  return (
    <div className="page">
      <div className="page-head"><h1>Lịch nghỉ công ty</h1><MonthNav month={month} onChange={setMonth} /></div>
      {loading && !data ? <Spinner /> : (
        <div className="card">
          <div className="cal-grid tall">
            {['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'].map((d) => <div key={d} className="cal-head">{d}</div>)}
            {Array.from({ length: pad }).map((_, i) => <div key={`p${i}`} className="cal-cell empty" />)}
            {Array.from({ length: days }).map((_, i) => {
              const date = `${month}-${String(i + 1).padStart(2, '0')}`;
              const list = onDay(date);
              return (
                <div key={date} className="cal-cell">
                  <span className="cal-day">{i + 1}</span>
                  {list.slice(0, 3).map(({ x, it }) => (
                    <Link key={x.id} to={`/request/${x.id}`} className={cx('cal-chip', x.status === 'pending' && 'pending')} style={x.color_type ? { borderLeft: `3px solid ${x.color_type}` } : undefined}
                      title={`${x.name} · ${x.group_name}${SESSION[it.session] ? ` (${SESSION[it.session]})` : ''}`}>{x.name}{it.value < 1 ? ' ½' : ''}</Link>
                  ))}
                  {list.length > 3 && <small className="muted">+{list.length - 3} người</small>}
                </div>
              );
            })}
          </div>
          <div className="legend"><span><i className="dot ci-leave" /> Đã duyệt</span><span><i className="dot ci-late" /> Chờ duyệt</span><span>Viền trái = màu loại phép</span></div>
        </div>
      )}
    </div>
  );
}

function AdjustModal({ target, funds, year, onClose, onDone }) {
  const toast = useToast();
  const [f, setF] = useState({ fund: funds[0]?.code || 'PN', delta: '', note: '' });
  const save = async () => {
    try { await api.post('/timeoff/adjust', { user_id: target.id, year, ...f }); toast('Đã điều chỉnh quỹ'); onDone(); } catch (e) { toast(e.message, 'error'); }
  };
  return (
    <Modal title={`Điều chỉnh quỹ · ${target.name}`} onClose={onClose} width={480}
      footer={<><button className="btn" onClick={onClose}>Huỷ</button><button className="btn btn-primary" onClick={save}>Lưu</button></>}>
      <div className="form-grid one">
        <Field label="Quỹ"><select className="input" value={f.fund} onChange={(e) => setF({ ...f, fund: e.target.value })}>{funds.map((x) => <option key={x.code} value={x.code}>{x.code} · {x.name}</option>)}</select></Field>
        <Field label="Số ngày (+ cộng, − trừ)" required><input className="input" inputMode="decimal" value={f.delta} placeholder="VD 1 hoặc -0,5" onChange={(e) => setF({ ...f, delta: e.target.value })} /></Field>
        <Field label="Lý do" required><textarea className="input" rows={3} value={f.note} placeholder="VD Làm thêm ngày lễ 2/9" onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

export function TimeoffBalances() {
  const { user, departments } = useApp();
  const toast = useToast();
  const [year, setYear] = useState(thisYear);
  const [data, reload, loading, error] = useFetch(() => api.get('/timeoff/balances', { year }), [year]);
  const [edits, setEdits] = useState({});
  const [adjust, setAdjust] = useState(null);
  useEffect(() => setEdits({}), [data]);
  const [q, setQ] = useState('');
  const [dep, setDep] = useState('');
  const fq = foldVi(q.trim());
  const items = (data?.items || []).filter((u) => (!fq || foldVi(u.name).includes(fq)) && (!dep || u.department_name === dep));
  const [shown, more] = useShowMore(items, 80, `${q}|${dep}|${year}`);
  const funds = data?.funds || [];
  const save = async (uid, code) => {
    try { await api.put('/timeoff/quota', { user_id: uid, year, fund: code, days: edits[`${uid}:${code}`] }); toast('Đã cập nhật quỹ'); reload(); } catch (e) { toast(e.message, 'error'); }
  };
  return (
    <div className="page">
      <div className="page-head"><h1>Quỹ ngày nghỉ nhân viên</h1>
        <div className="row gap-sm">
          <FilterSelect value={year} onChange={setYear} options={[1, 0, -1, -2].map((i) => ({ value: thisYear + i, label: `Năm ${thisYear + i}` }))} />
          {user.role === 'admin' && <Link className="btn" to="/timeoff/settings"><SlidersHorizontal size={15} /> Cài đặt</Link>}
        </div>
      </div>
      <div className="toolbar wrap">
        <div className="ww-search"><Search size={14} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tìm nhân viên" /></div>
        <FilterSelect value={dep} onChange={setDep} options={[{ value: '', label: 'Tất cả phòng ban' }, ...departments.map((d) => ({ value: d.name, label: d.name }))]} />
      </div>
      {error ? <div className="alert alert-error">{error.message}</div> : loading && !data ? <Spinner /> : (<>
        <div className="table-wrap mt"><table className="table">
          <thead><tr><th>Nhân viên</th><th>Phòng ban</th>{funds.map((f) => <th key={f.code} style={{ minWidth: 190 }}>{f.name} <small className="muted">cấp · đã dùng · còn</small></th>)}<th className="num">Không lương</th><th /></tr></thead>
          <tbody>{shown.map((u) => (
            <tr key={u.id}>
              <td><Link to={`/timeoff?user_id=${u.id}`} className="row gap-sm"><Avatar name={u.name} color={u.color} size={26} />{u.name}</Link></td>
              <td>{u.department_name}</td>
              {funds.map((f) => {
                const b = u.funds[f.code];
                const key = `${u.id}:${f.code}`;
                return (
                  <td key={f.code}><div className="row gap-sm">
                    <input className="input input-sm" type="number" min={0} max={365} step={0.5} value={edits[key] ?? b.granted} aria-label={`Cấp ${f.name}`}
                      onChange={(e) => setEdits({ ...edits, [key]: e.target.value })} style={{ width: 70 }} />
                    {edits[key] !== undefined && String(edits[key]) !== String(b.granted) && <button className="icon-btn" title="Lưu" onClick={() => save(u.id, f.code)}><Save size={15} /></button>}
                    <small className="muted" title={b.adjusted ? `Điều chỉnh ${fmtNum(b.adjusted)}` : undefined}>{b.adjusted ? `${b.adjusted > 0 ? '+' : ''}${fmtNum(b.adjusted)} · ` : ''}{fmtNum(b.used)}{b.pending ? ` (+${fmtNum(b.pending)})` : ''} ·</small>
                    <b className={b.remaining < 0 ? 'text-red' : ''}>{fmtNum(b.remaining)}</b>
                  </div></td>
                );
              })}
              <td className="num">{u.unpaid ? fmtNum(u.unpaid) : '—'}</td>
              <td><div className="row gap-sm"><button className="btn btn-sm" onClick={() => setAdjust(u)}>Điều chỉnh</button><Link className="link" to={`/timeoff?user_id=${u.id}`}>Chi tiết</Link></div></td>
            </tr>))}</tbody>
        </table></div>{more}</>
      )}
      {adjust && <AdjustModal target={adjust} funds={funds} year={year} onClose={() => setAdjust(null)} onDone={() => { setAdjust(null); reload(); }} />}
    </div>
  );
}

// ================================================================ Cài đặt (quản trị viên)
const newId = () => `n${Math.random().toString(36).slice(2, 8)}`;
const ruleText = (g) => [
  g.funds.length ? `Trừ ${g.funds.join(' → ')}` : 'Không trừ quỹ',
  !g.paid && 'không lương',
  g.limit_balance && '≤ số dư',
  g.min_advance_days != null && (g.min_advance_days >= 0 ? `tạo trước ${g.min_advance_days} ngày` : `tạo sau ≤ ${-g.min_advance_days} ngày`),
  g.max_days && `≤ ${fmtNum(g.max_days)} ngày/đơn`,
  g.max_per_cycle && `≤ ${g.max_per_cycle} đơn/chu kỳ`,
  (g.min_advance_days != null || g.max_days || g.max_per_cycle) && (g.rule_mode === 'block' ? 'bắt buộc' : 'cảnh báo'),
  g.confirm && 'cần HR xác nhận',
].filter(Boolean).join(' · ');

/** Bảng sửa nhanh một danh sách (loại phép / quỹ / ca làm). */
function ListEditor({ title, hint, rows, setRows, columns, blank, onSave }) {
  return (
    <div className="card">
      <div className="row"><h3 className="card-title grow">{title}</h3><button className="btn btn-sm" onClick={() => setRows([...rows, { ...blank, id: newId() }])}><Plus size={14} /> Thêm</button></div>
      {hint && <p className="muted small">{hint}</p>}
      <div className="table-wrap"><table className="table">
        <thead><tr>{columns.map((c) => <th key={c.key}>{c.label}</th>)}<th /></tr></thead>
        <tbody>{rows.map((r, i) => (
          <tr key={r.id}>
            {columns.map((c) => (
              <td key={c.key}>{c.type === 'check'
                ? <input type="checkbox" checked={r[c.key] !== false && r[c.key] !== 0} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, [c.key]: e.target.checked } : x)))} aria-label={c.label} />
                : <input className="input input-sm" type={c.type || 'text'} step={c.step} style={{ width: c.width }} value={r[c.key] ?? ''} aria-label={c.label}
                  onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, [c.key]: e.target.value } : x)))} />}</td>
            ))}
            <td><button className="icon-btn" aria-label="Xoá" onClick={() => setRows(rows.filter((_, j) => j !== i))}><Trash2 size={14} /></button></td>
          </tr>))}</tbody>
      </table></div>
      <button className="btn btn-primary mt" onClick={onSave}><Save size={15} /> Lưu {title.toLowerCase()}</button>
    </div>
  );
}

const STD_FIELDS = [
  { key: 'reason', label: 'Lý do', type: 'textarea', required: true },
  { key: 'handover_user', label: 'Người tiếp nhận bàn giao', type: 'user' },
  { key: 'handover_note', label: 'Nội dung bàn giao', type: 'textarea' },
];

function PolicyModal({ cfg, group, candidates, onClose, onDone }) {
  const toast = useToast();
  const isNew = !group;
  const [f, setF] = useState(() => ({
    group_id: group?.id || '', name: '', type_id: group?.type_id || cfg.types[0]?.id, color: group?.color || '', code: group?.code || '',
    paid: group ? group.paid : true, funds: group?.funds || ['PN'], limit_balance: !!group?.limit_balance, rule_mode: group?.rule_mode || 'warn',
    min_advance_days: group?.min_advance_days ?? '', max_days: group?.max_days ?? '', max_per_cycle: group?.max_per_cycle ?? '', confirm: !!group?.confirm, allow_proxy: group ? group.allow_proxy : true,
  }));
  const [mode, setMode] = useState(isNew ? 'create' : 'edit');
  const set = (k, v) => setF({ ...f, [k]: v });
  const toggleFund = (code) => set('funds', f.funds.includes(code) ? f.funds.filter((x) => x !== code) : [...f.funds, code]);
  const save = async () => {
    try {
      let gid = f.group_id;
      if (mode === 'create') {
        if (!f.name.trim()) return toast('Nhập tên nhóm nghỉ', 'error');
        gid = (await api.post('/request-groups', { name: f.name.trim(), category: 'Nghỉ phép & công tác', flow: 'sequential', manager_approval: true, custom_approvers: true, fields: STD_FIELDS })).id;
      }
      if (!gid) return toast('Chọn nhóm đề xuất', 'error');
      await api.put(`/timeoff/policies/${gid}`, { ...f, color: f.color || null });
      toast('Đã lưu cấu hình nhóm nghỉ');
      onDone();
    } catch (e) { toast(e.message, 'error'); }
  };
  return (
    <Modal title={isNew ? 'Thêm nhóm nghỉ' : `Cấu hình · ${group.name}`} onClose={onClose} width={720}
      footer={<><button className="btn" onClick={onClose}>Huỷ</button><button className="btn btn-primary" onClick={save}>Lưu</button></>}>
      {isNew && <Tabs value={mode} onChange={setMode} tabs={[{ value: 'create', label: 'Tạo nhóm mới' }, { value: 'attach', label: 'Gắn cho nhóm đề xuất có sẵn' }]} />}
      <div className="form-grid two">
        {mode === 'create' && <Field label="Tên nhóm nghỉ" required hint="Tạo kèm trường Lý do, Người / nội dung bàn giao; quản lý trực tiếp duyệt trước"><input className="input" value={f.name} placeholder="VD Nghỉ phép năm" onChange={(e) => set('name', e.target.value)} /></Field>}
        {mode === 'attach' && <Field label="Nhóm đề xuất" required><select className="input" value={f.group_id} onChange={(e) => set('group_id', Number(e.target.value) || '')}><option value="">—</option>{candidates.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></Field>}
        <Field label="Loại phép"><select className="input" value={f.type_id || ''} onChange={(e) => set('type_id', Number(e.target.value) || null)}>{cfg.types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
        <Field label="Mã nhóm"><input className="input" value={f.code} maxLength={12} placeholder="VD PN" onChange={(e) => set('code', e.target.value)} /></Field>
        <Field label="Màu riêng (để trống = màu loại phép)"><input className="input" type="color" value={f.color || cfg.types.find((t) => t.id === f.type_id)?.color || '#64748b'} onChange={(e) => set('color', e.target.value)} /></Field>
      </div>
      <h4 className="mt">Quỹ sử dụng <small className="muted">(thứ tự bấm = thứ tự trừ)</small></h4>
      <div className="row gap-sm wrap">
        {cfg.funds.filter((x) => x.active).map((x) => (
          <button key={x.code} type="button" className={cx('lv-fund', f.funds.includes(x.code) && 'on')} onClick={() => toggleFund(x.code)}>
            {f.funds.includes(x.code) && <b>{f.funds.indexOf(x.code) + 1}. </b>}{x.code} · {x.name}
          </button>
        ))}
      </div>
      <div className="form-grid two mt">
        <label className="check"><input type="checkbox" checked={f.paid} onChange={(e) => set('paid', e.target.checked)} /> Được trả lương</label>
        <label className="check"><input type="checkbox" checked={f.limit_balance} onChange={(e) => set('limit_balance', e.target.checked)} /> Không cho nghỉ quá số dư quỹ</label>
        <label className="check"><input type="checkbox" checked={f.confirm} onChange={(e) => set('confirm', e.target.checked)} /> Cần nhân sự xác nhận sau khi duyệt</label>
        <label className="check"><input type="checkbox" checked={f.allow_proxy} onChange={(e) => set('allow_proxy', e.target.checked)} /> Quản lý được tạo hộ</label>
      </div>
      <h4 className="mt">Luật nhóm</h4>
      <div className="form-grid three">
        <Field label="Tạo trước tối thiểu (ngày)" hint="Số âm = cho tạo sau tối đa N ngày"><input className="input" type="number" min={-365} max={365} value={f.min_advance_days} onChange={(e) => set('min_advance_days', e.target.value)} /></Field>
        <Field label="Tối đa ngày / đơn" hint="Bỏ qua ngày không có ca, ≤ 30"><input className="input" type="number" min={0.5} max={30} step={0.5} value={f.max_days} onChange={(e) => set('max_days', e.target.value)} /></Field>
        <Field label="Tối đa đơn / chu kỳ"><input className="input" type="number" min={1} max={100} value={f.max_per_cycle} onChange={(e) => set('max_per_cycle', e.target.value)} /></Field>
        <Field label="Khi vi phạm luật"><select className="input" value={f.rule_mode} onChange={(e) => set('rule_mode', e.target.value)}><option value="warn">Chỉ cảnh báo</option><option value="block">Bắt buộc (chặn gửi)</option></select></Field>
      </div>
      {!isNew && <p className="muted small">Người duyệt, người theo dõi, SLA và trường thông tin sửa ở <Link className="link" to={`/request/settings/group/${group.id}`}>Request › Cài đặt nhóm</Link>.</p>}
    </Modal>
  );
}

export function TimeoffSettings() {
  const toast = useToast();
  const [cfg, reload] = useFetch(() => api.get('/timeoff/config'), []);
  const [allGroups] = useFetch(() => api.get('/request-groups'), []);
  const [st, setSt] = useState(null);
  const [types, setTypes] = useState([]);
  const [funds, setFunds] = useState([]);
  const [shifts, setShifts] = useState([]);
  const [edit, setEdit] = useState(null);
  useEffect(() => {
    if (!cfg) return;
    setSt(cfg.settings); setTypes(cfg.types); setFunds(cfg.funds.map((f) => ({ ...f, active: !!f.active }))); setShifts(cfg.shifts.map((s) => ({ ...s, active: !!s.active })));
  }, [cfg]);
  if (!cfg || !st) return <div className="page"><Spinner /></div>;
  const list = Array.isArray(allGroups) ? allGroups : allGroups?.items || [];
  const candidates = list.filter((g) => !cfg.groups.some((x) => x.id === g.id));
  const clean = (rows) => rows.map(({ id, ...x }) => (String(id).startsWith('n') ? x : { id, ...x }));
  const put = async (url, body, msg) => { try { await api.put(url, body); toast(msg); reload(); } catch (e) { toast(e.message, 'error'); } };
  const typeOf = (id) => cfg.types.find((t) => t.id === id);
  return (
    <div className="page">
      <div className="page-head"><h1>Cài đặt LDL Timeoff</h1><button className="btn btn-primary" onClick={() => setEdit('new')}><Plus size={15} /> Thêm nhóm nghỉ</button></div>

      <div className="card">
        <h3 className="card-title">Nhóm nghỉ ({cfg.groups.length})</h3>
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Nhóm</th><th>Loại phép</th><th>Quy tắc</th><th className="num">Đơn</th><th>Trạng thái</th><th /></tr></thead>
          <tbody>{cfg.groups.map((g) => (
            <tr key={g.id}>
              <td><span className="row gap-xs"><i className="lv-dot" style={{ background: g.color || typeOf(g.type_id)?.color }} /><b>{g.name}</b>{g.code && <small className="muted">· {g.code}</small>}</span>
                <small className="muted block">{g.manager_approval ? 'Quản lý trực tiếp duyệt trước · ' : ''}{g.sla_hours ? `SLA ${g.sla_hours}h` : 'Không SLA'}</small></td>
              <td>{typeOf(g.type_id)?.name || '—'}</td>
              <td className="small">{ruleText(g)}</td>
              <td className="num">{g.request_count}</td>
              <td>{g.active ? <span className="badge badge-green">Đang mở</span> : <span className="badge">Tạm đóng</span>}</td>
              <td><div className="row gap-sm">
                <button className="icon-btn" aria-label="Sửa cấu hình" onClick={() => setEdit(g)}><Pencil size={14} /></button>
                <Link className="link small" to={`/request/settings/group/${g.id}`}>Người duyệt</Link>
              </div></td>
            </tr>))}</tbody>
        </table></div>
      </div>

      <div className="card">
        <h3 className="card-title">Hệ thống</h3>
        <div className="form-grid three">
          <Field label="Số ngày phép năm mặc định" hint="Quỹ PN khi chưa cấp riêng"><input className="input" type="number" min={0} max={365} value={st.annual_days} onChange={(e) => setSt({ ...st, annual_days: e.target.value })} /></Field>
          <Field label="Ngày bắt đầu chu kỳ tháng" hint="1–28; dùng cho luật số đơn mỗi chu kỳ"><input className="input" type="number" min={1} max={28} value={st.cycle_start_day} onChange={(e) => setSt({ ...st, cycle_start_day: e.target.value })} /></Field>
          <Field label="Nhóm đi muộn / về sớm">
            <select className="input" value={st.early_group_id || ''} onChange={(e) => setSt({ ...st, early_group_id: Number(e.target.value) || null })}>
              <option value="">—</option>{list.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
          </Field>
          <label className="check"><input type="checkbox" checked={st.auto_deduct} onChange={(e) => setSt({ ...st, auto_deduct: e.target.checked })} /> Tự động trừ phép theo thứ tự quỹ của nhóm (tắt = chỉ trừ quỹ đầu tiên)</label>
          <label className="check"><input type="checkbox" checked={st.count_saturday} onChange={(e) => setSt({ ...st, count_saturday: e.target.checked })} /> Thứ 7 là ngày có ca (tính vào ngày nghỉ)</label>
        </div>
        <button className="btn btn-primary mt" onClick={() => put('/timeoff/settings', st, 'Đã lưu cài đặt')}><Save size={15} /> Lưu cài đặt</button>
      </div>

      <div className="lv-grid">
        <ListEditor title="Ca làm" hint="Ca tiêu chuẩn để chọn khi đề xuất nghỉ; số công: ca sáng 0,5 + ca chiều 0,5 = 1 ngày." rows={shifts} setRows={setShifts}
          blank={{ name: '', start_time: '08:00', end_time: '12:00', value: 0.5, active: true }}
          columns={[{ key: 'name', label: 'Tên ca', width: 110 }, { key: 'start_time', label: 'Bắt đầu', type: 'time' }, { key: 'end_time', label: 'Kết thúc', type: 'time' },
            { key: 'value', label: 'Số công', type: 'number', step: 0.25, width: 70 }, { key: 'active', label: 'Dùng', type: 'check' }]}
          onSave={() => put('/timeoff/shifts', { items: clean(shifts) }, 'Đã lưu ca làm')} />
        <ListEditor title="Quỹ ngày nghỉ" hint="Cấp mỗi năm = số mặc định khi chưa cấp riêng cho nhân sự (Quỹ ngày nghỉ nhân viên)." rows={funds} setRows={setFunds}
          blank={{ code: '', name: '', annual_days: 0, active: true }}
          columns={[{ key: 'code', label: 'Mã', width: 70 }, { key: 'name', label: 'Tên quỹ', width: 130 }, { key: 'annual_days', label: 'Cấp / năm', type: 'number', step: 0.5, width: 80 }, { key: 'active', label: 'Dùng', type: 'check' }]}
          onSave={() => put('/timeoff/funds', { items: clean(funds) }, 'Đã lưu quỹ')} />
      </div>
      <ListEditor title="Loại phép" hint="Nhóm nghỉ được xếp theo loại phép trên menu tạo đề xuất và báo cáo." rows={types} setRows={setTypes}
        blank={{ name: '', color: '#64748b' }}
        columns={[{ key: 'name', label: 'Tên loại phép', width: 220 }, { key: 'color', label: 'Màu', type: 'color', width: 60 }]}
        onSave={() => put('/timeoff/types', { items: clean(types) }, 'Đã lưu loại phép')} />

      {edit && <PolicyModal cfg={cfg} group={edit === 'new' ? null : edit} candidates={candidates} onClose={() => setEdit(null)} onDone={() => { setEdit(null); reload(); }} />}
    </div>
  );
}
