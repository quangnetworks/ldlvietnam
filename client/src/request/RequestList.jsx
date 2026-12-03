import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Search, ChevronLeft, ChevronRight, Star, MessageSquare, Paperclip, Clock, X } from 'lucide-react';
import { api } from '../api.js';
import { useApp, useFetch, useToast } from '../context.jsx';
import { Avatar, Modal, Field, UserPicker } from '../components/ui.jsx';
import { useDebounced } from '../components/shell.jsx';
import { fmtDate, fmtDateTime, timeAgo, cx } from '../utils.js';
import { useRequestApp } from './RequestLayout.jsx';
import { STATUS } from './fields.jsx';

const TABS = [
  ['', 'Tất cả'], ['my_turn', 'Đến lượt duyệt'], ['overdue', 'Quá hạn'], ['pending', 'Chờ xử lý'], ['approved', 'Đã chấp thuận'],
  ['rejected', 'Đã từ chối'], ['returned', 'Đã trả lại'], ['starred', 'Đã đánh dấu'], ['draft', 'Bản nháp'],
];
const BOX_TITLE = { to_me: 'Gửi đến tôi', mine: 'Tôi gửi đi', following: 'Đang theo dõi' };

/** Trạng thái trống: điều gì nằm ở đây và (nếu có) một việc để lấp đầy. */
export function EmptyIllustration({ children }) {
  return <div className="rq-empty">{children}</div>;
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
const STEP_CLS = { approved: 'done', skipped: 'done', rejected: 'stop', returned: 'stop' };

/**
 * Tiến trình duyệt: mỗi người duyệt một đoạn (xong / đang giữ / dừng), kèm "đang chờ ai" và số bước đã qua.
 * Dùng ở dòng danh sách và đầu trang chi tiết.
 */
export function ApprovalProgress({ chain = [], status, wide = false }) {
  const { user } = useApp();
  if (!chain.length) return <span className="rq-prog"><small className="muted">Chưa có người duyệt</small></span>;
  const done = chain.filter((a) => STEP_CLS[a.status] === 'done').length;
  const current = status === 'pending' ? chain.find((a) => a.status === 'pending') : null;
  const stopped = chain.find((a) => STEP_CLS[a.status] === 'stop');
  const note = current ? (current.id === user?.id ? 'Chờ bạn duyệt' : `Chờ ${current.name}`) : stopped ? `${stopped.name} ${CHAIN_TEXT[stopped.status]}` : status === 'approved' ? 'Đã duyệt xong' : status === 'draft' ? 'Chưa gửi' : '';
  return (
    <span className={cx('rq-prog', wide && 'wide')} title={chain.map((a) => `${a.name}: ${CHAIN_TEXT[a.status] || ''}`).join('\n')}>
      <span className="rq-prog-bar" aria-hidden="true">
        {chain.map((a, i) => <i key={`${a.id}-${i}`} className={cx(STEP_CLS[a.status], a === current && 'now')} />)}
      </span>
      <span className="rq-prog-text">
        {current && <Avatar name={current.name} color={current.color} size={18} />}
        <span className="ellipsis">{note}</span>
        <span className="rq-prog-count">{done}/{chain.length}</span>
      </span>
    </span>
  );
}

/** Chấp thuận nhanh ngay trên dòng (ý kiến không bắt buộc); từ chối / trả lại cần lý do nên mở trang chi tiết. */
function QuickApprove({ q, onClose }) {
  const toast = useToast();
  const { bump } = useRequestApp();
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      await api.post(`/requests/${q.id}/decide`, { action: 'approve', comment });
      toast('Đã chấp thuận đề xuất');
      onClose();
      bump();
    } catch (e) { toast(e.message, 'error'); setBusy(false); }
  };
  return (
    <Modal title="Chấp thuận đề xuất" onClose={onClose} width={480}
      footer={<><Link className="btn" to={`/request/${q.id}`}>Xem chi tiết</Link><div className="grow" />
        <button className="btn" onClick={onClose}>Hủy</button>
        <button className="btn btn-success" disabled={busy} onClick={go}>{busy ? 'Đang gửi…' : 'Chấp thuận'}</button></>}>
      <p className="rq-qa-title"><b>{q.title}</b> <span className="rq-id">#{q.id}</span></p>
      <Field label="Ý kiến (không bắt buộc)">
        <textarea className="input" rows={3} autoFocus value={comment} onChange={(e) => setComment(e.target.value)} />
      </Field>
    </Modal>
  );
}

/** Hạn xử lý / thời điểm tạo ở cột phải của dòng. */
function When({ q }) {
  if (q.is_overdue) return <span className="rq-late" title={`Hạn ${fmtDateTime(q.deadline_at)}`}><Clock size={12} /> Quá hạn</span>;
  if (q.status === 'pending' && q.deadline_at) return <span className="rq-when" title={fmtDateTime(q.deadline_at)}>Hạn {fmtDate(q.deadline_at)}</span>;
  return <span className="rq-when" title={fmtDateTime(q.created_at)}>{timeAgo(q.created_at)}</span>;
}

/** Dòng danh sách: đánh dấu · trạng thái · tiêu đề và người tạo · tiến trình duyệt · hạn · thao tác. compact = thẻ ở cột trái khi xem chi tiết. */
export function RequestRow({ q, compact = false, active = false }) {
  const s = STATUS[q.status];
  const { bump } = useRequestApp();
  const [approving, setApproving] = useState(false);
  const star = async () => { try { await api.post(`/requests/${q.id}/star`); bump(); } catch { /* bỏ qua */ } };
  if (compact) {
    return (
      <Link to={`/request/${q.id}`} className={cx('rq-card', active && 'active', q.unread && 'unread')} aria-current={active ? 'page' : undefined}>
        <div className="rq-card-top"><b>{q.title}</b>{q.unread && <i className="rq-dot" aria-label="Chưa đọc" />}</div>
        <div className="rq-card-foot"><span className={cx('badge', s.cls)}>{s.label}</span><span className="ellipsis">{q.creator_name}</span><span className="grow" /><When q={q} /></div>
      </Link>
    );
  }
  return (
    <div className={cx('rq-row', q.my_turn && 'turn', q.unread && 'unread', q.is_overdue && 'late')}>
      <button type="button" className={cx('rq-star', q.starred && 'on')} onClick={star} aria-label={q.starred ? 'Bỏ đánh dấu' : 'Đánh dấu'}><Star size={16} fill={q.starred ? 'currentColor' : 'none'} /></button>
      <span className={cx('badge', s.cls)}>{s.label}</span>
      <div className="rq-row-main">
        <Link to={`/request/${q.id}`} className="rq-row-title">
          {q.unread && <i className="rq-dot" aria-label="Chưa đọc" />}<span className="ellipsis">{q.title}</span> <span className="rq-id">#{q.id}</span>
        </Link>
        <div className="rq-row-meta">
          <span className="rq-group-tag">{q.group_name || 'Đề xuất trực tiếp'}</span>
          <span className="row gap-xs"><Avatar name={q.creator_name} color={q.creator_color} size={18} />{q.creator_name}</span>
          {q.attachment_count > 0 && <span className="rq-meta-n" title="Tệp đính kèm"><Paperclip size={12} /> {q.attachment_count}</span>}
          {q.comment_count > 0 && <span className="rq-meta-n" title="Thảo luận"><MessageSquare size={12} /> {q.comment_count}</span>}
        </div>
      </div>
      <ApprovalProgress chain={q.approver_chain} status={q.status} />
      <When q={q} />
      <div className="rq-row-act">
        {q.my_turn ? <button type="button" className="btn btn-sm btn-success" onClick={() => setApproving(true)}>Chấp thuận</button> : null}
      </div>
      {approving && <QuickApprove q={q} onClose={() => setApproving(false)} />}
    </div>
  );
}

/** Khung chờ khi đang tải: đúng hình các dòng sắp hiện. */
function SkeletonRows({ n = 3 }) {
  return <div className="rq-list" aria-busy="true" aria-label="Đang tải">{Array.from({ length: n }, (_, i) => <div key={i} className="rq-row rq-skel"><i /><i /><i /></div>)}</div>;
}

/** Màn hình đầu: việc chờ tôi duyệt (quá hạn và sắp đến hạn lên trước) và đề xuất của tôi đang chờ. */
function Overview() {
  const { version } = useRequestApp();
  const [turn, , , turnErr] = useFetch(() => api.get('/requests', { tab: 'my_turn', sort: 'deadline' }), [version]);
  const [mine, , , mineErr] = useFetch(() => api.get('/requests', { box: 'mine', tab: 'pending' }), [version]);
  const section = (title, data, err, more, empty) => (
    <section className="rq-sec">
      <header className="rq-sec-head">
        <h2>{title}{data?.total ? <span className="rq-sec-n">{data.total}</span> : null}</h2>
        {data?.total > 5 && <Link className="link small" to={more}>Xem tất cả</Link>}
      </header>
      {err ? <div className="alert alert-error">Không tải được danh sách. Tải lại trang để thử lại.</div>
        : !data ? <SkeletonRows n={2} />
          : !data.items.length ? <EmptyIllustration>{empty}</EmptyIllustration>
            : <div className="rq-list">{data.items.slice(0, 5).map((q) => <RequestRow key={q.id} q={q} />)}</div>}
    </section>
  );
  return (
    <div className="rq-overview">
      {section('Chờ bạn duyệt', turn, turnErr, '/request?tab=my_turn&sort=deadline', 'Không có đề xuất nào chờ bạn duyệt.')}
      {section('Đề xuất của bạn đang chờ', mine, mineErr, '/request?box=mine&tab=pending',
        <>Bạn không có đề xuất nào đang chờ duyệt. <Link to="/request/new" className="link">Tạo đề xuất</Link></>)}
    </div>
  );
}

export default function RequestList({ adminAll = false }) {
  const { groups, counts, version } = useRequestApp();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState(params.get('q') || '');
  const [filterOpen, setFilterOpen] = useState(false);
  const dq = useDebounced(search, 350);
  const query = useMemo(() => ({ ...Object.fromEntries(params.entries()), q: dq }), [params, dq]);
  const [data, , loading, error] = useFetch(() => api.get('/requests', query), [JSON.stringify(query), version]);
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
  // trang đầu chưa lọc gì: tổng quan việc của tôi phía trên danh sách đầy đủ
  const home = !adminAll && ![...params.keys()].length && !dq;
  return (
    <div className="rq-page">
      <div className="rq-head">
        <div className="grow">
          <h1>{title} {group && <button className="icon-btn sm" onClick={() => setParam({ group_id: '' })} aria-label="Bỏ lọc nhóm"><X size={15} /></button>}</h1>
        </div>
        <div className="rq-actions">
          <div className="rq-searchbox"><input type="search" aria-label="Tìm kiếm đề xuất" autoComplete="off" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Tìm kiếm đề xuất…" /><Search size={15} /></div>
          <button className={cx('btn', filterCount && 'btn-outline-primary')} onClick={() => setFilterOpen(true)}>Bộ lọc{filterCount > 0 && ` (${filterCount})`} <ChevronRight size={14} /></button>
          <Link className="btn btn-primary" to={group ? `/request/new?group_id=${group.id}` : '/request/new'}>Tạo đề xuất</Link>
        </div>
      </div>
      {home && <Overview />}
      {home && <h2 className="rq-all-title">Tất cả đề xuất</h2>}
      <div className="rq-tabs" role="tablist" aria-label="Lọc theo trạng thái">
        {TABS.map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={cx(tab === k && 'active')} onClick={() => setParam({ tab: k })}>
            {l}{badge[k] ? <span className="rq-count">{badge[k]}</span> : null}
          </button>
        ))}
      </div>
      {error ? <div className="alert alert-error">Không tải được danh sách đề xuất. Tải lại trang để thử lại.</div>
        : loading && !data ? <SkeletonRows /> : !data.items.length ? (
          <EmptyIllustration>Không có đề xuất nào ở mục này. <Link to="/request/new" className="link">Tạo đề xuất mới</Link></EmptyIllustration>
        ) : (
          <div className="rq-list">{data.items.map((q) => <RequestRow key={q.id} q={q} />)}</div>
        )}
      {data && data.total > data.limit && (
        <div className="simple-pager">
          <button className="icon-btn" aria-label="Trang trước" disabled={data.page <= 1} onClick={() => setParam({ page: data.page - 1 })}><ChevronLeft size={16} /></button>
          <span>Trang {data.page}</span>
          <button className="icon-btn" aria-label="Trang sau" disabled={data.page * data.limit >= data.total} onClick={() => setParam({ page: data.page + 1 })}><ChevronRight size={16} /></button>
        </div>
      )}
      {filterOpen && <FilterModal params={params} onClose={() => setFilterOpen(false)} onApply={(f) => { setParam(f); setFilterOpen(false); }} />}
    </div>
  );
}
