import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Search, ChevronRight, Star, MessageSquare, Paperclip, Clock, X } from 'lucide-react';
import { api } from '../api.js';
import { useApp, useFetch } from '../context.jsx';
import { Avatar, Spinner, Modal, Field, UserPicker } from '../components/ui.jsx';
import { useDebounced } from '../components/shell.jsx';
import { fmtDate, fmtDateTime, timeAgo, cx } from '../utils.js';
import { useRequestApp } from './RequestLayout.jsx';
import { STATUS } from './fields.jsx';

const TABS = [
  ['', 'Tất cả'], ['my_turn', 'Đến lượt duyệt'], ['overdue', 'Quá hạn'], ['pending', 'Chờ xử lý'], ['approved', 'Đã chấp thuận'],
  ['rejected', 'Đã từ chối'], ['returned', 'Đã trả lại'], ['starred', 'Đã đánh dấu'], ['draft', 'Bản nháp'],
];
const BOX_TITLE = { to_me: 'Gửi đến tôi', mine: 'Tôi gửi đi', following: 'Đang theo dõi' };

export function EmptyIllustration({ children }) {
  return (
    <div className="rq-empty">
      <svg width="220" height="170" viewBox="0 0 220 170" aria-hidden="true">
        <ellipse cx="110" cy="150" rx="90" ry="10" fill="#e9f7ef" />
        <rect x="70" y="20" width="110" height="120" rx="6" fill="#fff" stroke="#2f9e44" strokeWidth="2" />
        {[40, 58, 76, 94, 112].map((y) => <rect key={y} x="84" y={y} width={y % 36 ? 70 : 50} height="6" rx="3" fill="#d3f9d8" />)}
        <circle cx="52" cy="92" r="30" fill="#d3f9d8" />
        <path d="M40 92l9 9 17-19" stroke="#2f9e44" strokeWidth="5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <div className="muted">{children}</div>
    </div>
  );
}

/** Bộ lọc kiểu Base Request: sắp xếp, xử lý, kết quả, nhóm, người tạo, phạm vi, ngày tạo. */
function FilterModal({ params, onApply, onClose }) {
  const { users } = useApp();
  const { groups } = useRequestApp();
  const pick = (k) => params.get(k) || '';
  const [f, setF] = useState({ sort: pick('sort'), handled: pick('handled'), result: pick('result'), group_id: pick('group_id'), scope: pick('scope'),
    creator_id: params.get('creator_id') ? Number(params.get('creator_id')) : null, from: pick('from'), to: pick('to') });
  const Seg = ({ k, options }) => (
    <div className="rq-seg">{options.map(([v, l]) => <button key={v} type="button" className={cx(f[k] === v && 'on')} onClick={() => setF({ ...f, [k]: v })}>{l}</button>)}</div>
  );
  return (
    <Modal title="Bộ lọc" onClose={onClose} width={520}
      footer={<><button className="btn" onClick={() => onApply({ sort: '', handled: '', result: '', group_id: '', scope: '', creator_id: '', from: '', to: '' })}>Xoá bộ lọc</button><div className="grow" />
        <button className="btn" onClick={onClose}>Hủy</button><button className="btn btn-primary" onClick={() => onApply(f)}>Áp dụng</button></>}>
      <div className="form-grid one">
        <Field label="Sắp xếp"><Seg k="sort" options={[['', 'Tạo / cập nhật gần đây'], ['relevant', 'Phù hợp nhất'], ['oldest', 'Cũ nhất'], ['deadline', 'Sắp đến hạn']]} /></Field>
        <Field label="Xử lý"><Seg k="handled" options={[['', 'Tất cả'], ['done', 'Đã xử lý'], ['todo', 'Chưa xử lý']]} /></Field>
        <Field label="Kết quả"><Seg k="result" options={[['', 'Tất cả'], ['approved', 'Đã chấp thuận'], ['rejected', 'Từ chối'], ['returned', 'Đã trả lại']]} /></Field>
        <Field label="Phạm vi"><Seg k="scope" options={[['', 'Tất cả nhóm'], ['direct', 'Đề xuất trực tiếp']]} /></Field>
        <Field label="Nhóm"><select className="input" value={f.group_id} onChange={(e) => setF({ ...f, group_id: e.target.value })}>
          <option value="">Tất cả nhóm</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></Field>
        <Field label="Người tạo"><UserPicker users={users} value={f.creator_id} onChange={(v) => setF({ ...f, creator_id: v })} placeholder="Tất cả" /></Field>
        <div className="form-grid">
          <Field label="Tạo từ ngày"><input type="date" className="input" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
          <Field label="Đến ngày"><input type="date" className="input" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
        </div>
      </div>
    </Modal>
  );
}

const CHAIN_TEXT = { approved: 'đã duyệt', rejected: 'từ chối', returned: 'trả lại', skipped: 'không cần duyệt', pending: 'chờ duyệt' };
const CHAIN_MARK = { approved: '✓', rejected: '✕', returned: '↩' };
/** Chuỗi ảnh người duyệt theo thứ tự, dấu ✓ khi đã duyệt (✕ từ chối, ↩ trả lại). */
export function ApproverChain({ chain = [], size = 24 }) {
  if (!chain.length) return null;
  return (
    <span className="rq-chain">
      {chain.slice(0, 5).map((a) => (
        <span key={a.id} className={cx('rq-chain-item', a.status)} title={`${a.name} · ${CHAIN_TEXT[a.status] || ''}`}>
          <Avatar name={a.name} color={a.color} size={size} />{CHAIN_MARK[a.status] && <i>{CHAIN_MARK[a.status]}</i>}
        </span>
      ))}
      {chain.length > 5 && <small className="muted">+{chain.length - 5}</small>}
    </span>
  );
}

/** Dòng danh sách kiểu Base Request: ☆ · trạng thái · người tạo · chuỗi người duyệt · bình luận · ngày · chấm chưa đọc. compact = thẻ ở cột trái khi xem chi tiết. */
export function RequestRow({ q, compact = false, active = false }) {
  const s = STATUS[q.status];
  const { bump } = useRequestApp();
  const star = async (e) => { e.preventDefault(); e.stopPropagation(); try { await api.post(`/requests/${q.id}/star`); bump(); } catch { /* bỏ qua */ } };
  if (compact) {
    return (
      <Link to={`/request/${q.id}`} className={cx('rq-card', active && 'active', q.unread && 'unread')}>
        <div className="rq-card-top"><span className={cx('rq-check', q.status === 'approved' && 'ok')}>{q.status === 'approved' ? '✓' : ''}</span>
          <b>{q.title}</b>{q.unread && <i className="rq-dot" />}</div>
        <small className="muted rq-card-sum">Nhóm: {q.group_name || 'Đề xuất trực tiếp'} · <span className={cx('badge', s.cls)}>{s.label}</span></small>
        <div className="rq-card-foot"><Avatar name={q.creator_name} color={q.creator_color} size={20} /><span>{q.creator_name}</span><span className="grow" /><small className="muted">{fmtDate(q.created_at)}</small></div>
      </Link>
    );
  }
  return (
    <Link to={`/request/${q.id}`} className={cx('rq-row', q.my_turn && 'turn', q.unread && 'unread')}>
      <button type="button" className={cx('rq-star', q.starred && 'on')} onClick={star} aria-label={q.starred ? 'Bỏ đánh dấu' : 'Đánh dấu'}><Star size={16} fill={q.starred ? 'currentColor' : 'none'} /></button>
      <span className={cx('badge', s.cls)}>{s.label}</span>
      <div className="grow rq-row-main">
        <div className="rq-row-title">{q.title} <span className="muted">#{q.id}</span></div>
        <div className="rq-row-meta">
          <span className="tag tag-blue-outline">{q.group_name || 'Đề xuất trực tiếp'}</span>
          <span className="row gap-xs"><Avatar name={q.creator_name} color={q.creator_color} size={18} />{q.creator_name}</span>
          {q.attachment_count > 0 && <span className="muted mini"><Paperclip size={12} /> {q.attachment_count}</span>}
          {q.is_overdue && <span className="text-red mini"><Clock size={11} /> Quá hạn</span>}
          {q.my_turn && <span className="text-blue mini">Đến lượt bạn duyệt</span>}
        </div>
      </div>
      <ApproverChain chain={q.approver_chain} />
      <span className={cx('rq-cmt', !q.comment_count && 'zero')}><MessageSquare size={13} /> {q.comment_count}</span>
      <span className="rq-date" title={fmtDateTime(q.created_at)}>{timeAgo(q.created_at)}</span>
      <i className={cx('rq-dot', !q.unread && 'read')} title={q.unread ? 'Chưa đọc' : 'Đã đọc'} />
    </Link>
  );
}

export default function RequestList({ adminAll = false }) {
  const { groups, counts, version } = useRequestApp();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState(params.get('q') || '');
  const [filterOpen, setFilterOpen] = useState(false);
  const dq = useDebounced(search, 350);
  const query = useMemo(() => ({ ...Object.fromEntries(params.entries()), q: dq }), [params, dq]);
  const [data, , loading] = useFetch(() => api.get('/requests', query), [JSON.stringify(query), version]);
  // danh sách thu gọn bên trái trang chi tiết (xem cạnh nhau) dùng lại bộ lọc đang xem
  useEffect(() => { try { sessionStorage.setItem('rq_last_query', JSON.stringify(query)); } catch { /* chế độ riêng tư */ } }, [query]);
  const setParam = (patch) => {
    const n = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) (v === '' || v == null ? n.delete(k) : n.set(k, v));
    if (!('page' in patch)) n.delete('page');
    setParams(n);
  };
  const tab = params.get('tab') || '';
  const group = groups.find((g) => String(g.id) === params.get('group_id'));
  const title = adminAll ? 'Tất cả đề xuất hệ thống' : group ? group.name : BOX_TITLE[params.get('box')] || 'Danh sách đề xuất';
  const badge = { my_turn: counts?.my_turn, overdue: counts?.overdue, draft: counts?.draft };
  const filterCount = ['creator_id', 'from', 'to', 'sort', 'handled', 'result', 'scope'].filter((k) => params.get(k)).length;
  return (
    <div className="rq-page">
      <div className="rq-head">
        <div className="grow">
          <h1>{title} {group && <button className="icon-btn sm" onClick={() => setParam({ group_id: '' })} aria-label="Bỏ lọc nhóm"><X size={15} /></button>}</h1>
          <div className="rq-tabs">
            {TABS.map(([k, l]) => (
              <button key={k} className={cx(tab === k && 'active')} onClick={() => setParam({ tab: k })}>
                {l}{badge[k] ? <span className="rq-count">{badge[k]}</span> : null}
              </button>
            ))}
          </div>
        </div>
        <div className="rq-actions">
          <div className="rq-searchbox"><input type="search" aria-label="Tìm kiếm đề xuất" autoComplete="off" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Tìm kiếm đề xuất…" /><Search size={15} /></div>
          <button className={cx('btn', filterCount && 'btn-outline-primary')} onClick={() => setFilterOpen(true)}>Bộ lọc {filterCount > 0 && `(${filterCount})`} <ChevronRight size={14} /></button>
          <Link className="btn btn-primary" to={group ? `/request/new?group_id=${group.id}` : '/request/new'}>Tạo đề xuất</Link>
        </div>
      </div>
      {loading && !data ? <Spinner /> : !data.items.length ? (
        <EmptyIllustration>Không có đề xuất nào được hiển thị. <Link to="/request/new" className="text-blue">Tạo đề xuất mới?</Link></EmptyIllustration>
      ) : (
        <div className="rq-list">{data.items.map((q) => <RequestRow key={q.id} q={q} />)}</div>
      )}
      {data && (
        <div className="simple-pager">
          <button className="icon-btn" aria-label="Trang trước" disabled={data.page <= 1} onClick={() => setParam({ page: data.page - 1 })}>←</button>
          <span>Trang {data.page}</span>
          <button className="icon-btn" aria-label="Trang sau" disabled={data.page * data.limit >= data.total} onClick={() => setParam({ page: data.page + 1 })}>→</button>
        </div>
      )}
      {filterOpen && <FilterModal params={params} onClose={() => setFilterOpen(false)} onApply={(f) => { setParam(f); setFilterOpen(false); }} />}
    </div>
  );
}
