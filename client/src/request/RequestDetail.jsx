import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft, Star, Eye, Pencil, Send, Ban, Trash2, CheckCircle2, XCircle, Undo2, Clock, Paperclip, Link2, Printer, Zap, UserPlus, RotateCw, Copy,
  MoreHorizontal, Download, Lock, Unlock, BellRing, ChevronDown, ChevronRight, ListTodo, Plus, X, Webhook, CopyPlus, MessageSquare,
} from 'lucide-react';
import { api, toFormData } from '../api.js';
import { useApp, useFetch, useToast } from '../context.jsx';
import { Avatar, Spinner, FileChip, Modal, Field, Dropdown, UserPicker } from '../components/ui.jsx';
import { fmtDate, fmtDateTime, timeAgo, cx } from '../utils.js';
import { useRequestApp } from './RequestLayout.jsx';
import { STATUS, fieldDisplay, flowLabel } from './fields.jsx';
import { StatusSteps } from './RequestForm.jsx';
import { RequestRow, ApprovalProgress } from './RequestList.jsx';
import GroupGuide from './GroupGuide.jsx';
import FileViewer, { InlinePreview } from '../components/FileViewer.jsx';
import CommentBox, { CommentList } from '../components/CommentBox.jsx';
import { RequestAssetCard } from '../asset/Finance.jsx';
import { LeaveSummary } from '../hrm/LeavePicker.jsx';
import { downloadFilledDocx } from './docxTemplate.js';

const DECIDE = {
  approve: { title: 'Chấp thuận đề xuất', btn: 'Chấp thuận', cls: 'btn-success', need: false },
  reject: { title: 'Từ chối đề xuất', btn: 'Từ chối', cls: 'btn-danger', need: true },
  return: { title: 'Trả lại đề xuất', btn: 'Trả lại', cls: 'btn-primary', need: true },
};
/** "Hành động chính" = các mốc của luồng duyệt; phần còn lại nằm trong "Lịch sử hoạt động". */
const MAIN_ACTIONS = ['created', 'submitted', 'approved', 'rejected', 'returned', 'cancelled', 'confirmed', 'automation'];
const TASK_STATUS = { todo: 'Chưa làm', doing: 'Đang làm', review: 'Chờ duyệt', done: 'Hoàn thành', failed: 'Không đạt' };

/** Kết quả tự động hoá khi đề xuất được duyệt (VD tuyển dụng → tài khoản + hồ sơ HRM). */
function AutomationCard({ q, act, toast }) {
  const { label, result: r, can_run: canRun } = q.automation;
  return (
    <Block title={<><Zap size={14} /> TỰ ĐỘNG HOÁ</>}>
      <p className="small muted">{label}</p>
      {!r && <p className="small">{q.status === 'approved' ? 'Chưa chạy.' : 'Sẽ chạy khi đề xuất được duyệt xong.'}</p>}
      {r?.status === 'done' && (
        <>
          <p className="small text-green"><UserPlus size={14} /> Đã tạo nhân sự <b>{r.name}</b>, tài khoản <code>@{r.username}</code>{!r.user_exists && ' (đã bị xoá)'}</p>
          {r.temp_password && (
            <p className="small">Mật khẩu tạm: <code>{r.temp_password}</code>{' '}
              <button className="icon-btn" title="Sao chép" onClick={() => { navigator.clipboard?.writeText(r.temp_password); toast('Đã sao chép mật khẩu'); }}><Copy size={13} /></button>
              <small className="muted block">Chỉ quản lý nhân sự thấy. Gửi cho nhân sự mới và nhắc đổi mật khẩu khi đăng nhập.</small></p>
          )}
          {r.procedure_id && <p className="small muted">Đã mở thủ tục nhận việc.</p>}
          {r.warnings?.map((w) => <p key={w} className="small text-orange">• {w}</p>)}
          {canRun && r.user_exists && <Link className="btn btn-sm btn-primary" to={`/hrm/employees/${r.user_id}`}>Mở hồ sơ HRM để cập nhật</Link>}
        </>
      )}
      {r?.status === 'error' && (
        <>
          <p className="small text-red">Chưa tạo được: {r.error}</p>
          {canRun && <button className="btn btn-sm" onClick={() => act(() => api.post(`/requests/${q.id}/automation/run`), 'Đã chạy lại tự động hoá')}><RotateCw size={14} /> Chạy lại</button>}
        </>
      )}
      {r?.at && <small className="muted block">{fmtDateTime(r.at)}</small>}
    </Block>
  );
}

/** Khối thu gọn được ở cột phải / mục ở cột giữa (tiêu đề in hoa như Base). */
function Block({ title, right, children, defaultOpen = true, className }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className={cx('rq-block', className)}>
      <header><button type="button" className="rq-block-toggle" onClick={() => setOpen(!open)}>{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />} {title}</button>{right}</header>
      {open && <div className="rq-block-body">{children}</div>}
    </section>
  );
}

/** Danh sách thu gọn bên trái (xem cạnh nhau) — giữ bộ lọc của trang danh sách vừa xem. */
function SplitList({ currentId }) {
  let query = {};
  try { query = JSON.parse(sessionStorage.getItem('rq_last_query') || '{}'); } catch { query = {}; }
  const { version } = useRequestApp();
  const [data] = useFetch(() => api.get('/requests', query), [JSON.stringify(query), version]);
  const back = `/request${Object.keys(query).length ? `?${new URLSearchParams(Object.entries(query).filter(([, v]) => v)).toString()}` : ''}`;
  return (
    <aside className="rq-split-list">
      <div className="rq-split-head"><Link to={back} className="link small"><ArrowLeft size={13} /> Danh sách</Link><small className="muted">Bộ lọc: {query.tab || query.box ? 'đang lọc' : 'Tất cả'}</small></div>
      {(data?.items || []).map((x) => <RequestRow key={x.id} q={x} compact active={x.id === currentId} />)}
    </aside>
  );
}

function AddFollowersModal({ q, onClose, onDone }) {
  const { users } = useApp();
  const [ids, setIds] = useState([]);
  return (
    <Modal title="Thêm người theo dõi" onClose={onClose} width={480}
      footer={<><button className="btn" onClick={onClose}>Huỷ</button><button className="btn btn-primary" disabled={!ids.length} onClick={() => onDone(ids)}>Thêm</button></>}>
      <UserPicker users={users} multiple exclude={q.followers.map((f) => f.id)} value={ids} onChange={setIds} placeholder="Chọn người theo dõi" />
    </Modal>
  );
}

export default function RequestDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const { users } = useApp();
  const { bump } = useRequestApp();
  const [q, reload, loading, error] = useFetch(() => api.get(`/requests/${id}`), [id]);
  const [comments, reloadComments] = useFetch(() => api.get(`/requests/${id}/comments`), [id]);
  const [activity, reloadActivity] = useFetch(() => api.get(`/requests/${id}/activity`), [id]);
  const [decide, setDecide] = useState(null);
  const [reason, setReason] = useState('');
  const [viewing, setViewing] = useState(null);
  const [task, setTask] = useState({ title: '', assignee_id: null, due_date: '' });
  const [link, setLink] = useState(null);
  const [addFollowers, setAddFollowers] = useState(false);

  if (error) return <div className="rq-page"><div className="alert alert-error">{error.message === 'Bạn không có quyền xem đề xuất này' ? 'Bạn không có quyền xem đề xuất này.' : error.message}</div></div>;
  if (loading && !q) return <div className="rq-page"><Spinner /></div>;
  const act = async (fn, msg) => {
    try {
      const r = await fn();
      if (msg) toast(msg);
      reload(); reloadActivity(); bump();
      return r;
    } catch (e) { toast(e.message, 'error'); return null; }
  };
  const usersById = Object.fromEntries((q.users || []).map((u) => [u.id, u.name]));
  const s = STATUS[q.status];
  const url = (f) => api.url(`/requests/${id}/attachments/${f.id}`);
  const downloadAll = () => q.attachments.forEach((f, i) => setTimeout(() => {
    const a = document.createElement('a'); a.href = url(f); a.download = f.original_name; document.body.appendChild(a); a.click(); a.remove();
  }, i * 400));
  const main = (activity || []).filter((a) => MAIN_ACTIONS.includes(a.action)).slice().reverse();
  // ba nút duyệt: ở thanh đầu trang (máy tính) và thanh cố định đáy màn hình (điện thoại)
  const decideButtons = (
    <>
      <button className="btn" onClick={() => setDecide('return')}><Undo2 size={15} /> Trả lại</button>
      <button className="btn btn-danger" onClick={() => setDecide('reject')}><XCircle size={15} /> Từ chối</button>
      <button className="btn btn-success" onClick={() => setDecide('approve')}><CheckCircle2 size={15} /> Chấp thuận</button>
    </>
  );
  const addTask = async () => {
    if (!task.title.trim()) return;
    if (await act(() => api.post(`/requests/${id}/tasks`, { ...task, assignee_id: task.assignee_id || undefined }), 'Đã tạo công việc trên Wework')) setTask({ title: '', assignee_id: null, due_date: '' });
  };

  return (
    <div className="rq-split">
      <SplitList currentId={q.id} />
      <div className="rq-page rq-detail">
        <div className="rq-head">
          <button className="icon-btn rq-back" onClick={() => navigate(-1)} aria-label="Quay lại"><ArrowLeft size={18} /></button>
          <div className="grow rq-dtitle">
            <div className="rq-dmeta">
              <span className="rq-id">#{q.id}</span>
              <span className={cx('badge', s.cls)}>{s.label}</span>
              {q.is_overdue && <span className="rq-late"><Clock size={12} /> Quá hạn duyệt</span>}
            </div>
            <h1>{q.title}</h1>
            <ApprovalProgress chain={(q.approvers || []).map((a) => ({ id: a.user_id, name: a.name, color: a.color, status: a.status }))} status={q.status} wide />
          </div>
          <button className={cx('icon-btn', q.starred && 'starred')} title="Đánh dấu đề xuất" onClick={() => act(() => api.post(`/requests/${id}/star`))}><Star size={18} fill={q.starred ? 'currentColor' : 'none'} /></button>
          <button className={cx('icon-btn', q.following && 'text-blue')} title={q.following ? 'Bỏ theo dõi' : 'Theo dõi'} onClick={() => act(() => api.post(`/requests/${id}/follow`))}><Eye size={18} /></button>
          <Dropdown align="right" width={250} trigger={(o, t) => <button className="icon-btn" onClick={t} aria-label="Thao tác khác"><MoreHorizontal size={18} /></button>}>
            {(close) => (
              <>
                <button type="button" className="menu-item" onClick={() => { close(); navigator.clipboard?.writeText(window.location.href); toast('Đã sao chép đường dẫn'); }}><Link2 size={15} /> Sao chép đường dẫn</button>
                <button type="button" className="menu-item" onClick={() => { close(); navigate(`/request/${id}/print`); }}><Printer size={15} /> In đề xuất</button>
                <button type="button" className="menu-item" onClick={() => { close(); navigate(`/request/${id}/print?comments=1`); }}><MessageSquare size={15} /> In đề xuất và thảo luận</button>
                {(q.group_files || []).filter((f) => f.kind === 'print').map((f) => (
                  <button key={f.id} type="button" className="menu-item" onClick={async () => { close(); try { await downloadFilledDocx(q, f); } catch (e) { toast(e.message, 'error'); } }}><Download size={15} /> In theo mẫu: {f.original_name.replace(/\.docx$/i, '')}</button>
                ))}
                <button type="button" className="menu-item" onClick={() => { close(); act(() => api.post(`/requests/${id}/star`), q.starred ? 'Đã bỏ đánh dấu' : 'Đã đánh dấu'); }}><Star size={15} /> {q.starred ? 'Bỏ đánh dấu' : 'Đánh dấu đề xuất'}</button>
                <button type="button" className="menu-item" onClick={async () => { close(); const r = await act(() => api.post(`/requests/${id}/duplicate`), 'Đã nhân bản thành bản nháp'); if (r?.id) navigate(`/request/${r.id}/edit`); }}><CopyPlus size={15} /> Nhân bản đề xuất</button>
                <Link className="menu-item" to="/request/settings/webhooks" onClick={close}><Webhook size={15} /> Lịch sử webhook</Link>
                {q.can_edit && <Link className="menu-item" to={`/request/${id}/edit`} onClick={close}><Pencil size={15} /> Chỉnh sửa đề xuất</Link>}
                <button type="button" className="menu-item" onClick={() => { close(); setAddFollowers(true); }}><UserPlus size={15} /> Thêm nhiều người theo dõi</button>
                {q.can_manage && q.status === 'pending' && <button type="button" className="menu-item" onClick={() => { close(); act(() => api.post(`/requests/${id}/remind`), 'Đã nhắc người duyệt'); }}><BellRing size={15} /> Nhắc người duyệt</button>}
                {q.can_manage && <button type="button" className="menu-item" onClick={() => { close(); act(() => api.post(`/requests/${id}/lock-comments`), q.comments_locked ? 'Đã mở khoá thảo luận' : 'Đã khoá thảo luận'); }}>{q.comments_locked ? <Unlock size={15} /> : <Lock size={15} />} {q.comments_locked ? 'Mở khoá thảo luận' : 'Khoá thảo luận'}</button>}
                {(q.status === 'draft' || q.status === 'cancelled') && q.can_manage && (
                  <button type="button" className="menu-item danger" onClick={async () => { close(); if (window.confirm('Xoá đề xuất?')) { await api.del(`/requests/${id}`); bump(); navigate('/request'); } }}><Trash2 size={15} /> Xoá đề xuất</button>
                )}
              </>
            )}
          </Dropdown>
        </div>

        {q.my_turn && (
          <div className="approve-bar">
            <span className="grow"><b>Đến lượt bạn duyệt</b>{q.deadline_at && <small className={cx('block', q.is_overdue ? 'rq-late-text' : 'muted')}>Hạn {fmtDateTime(q.deadline_at)}</small>}</span>
            {decideButtons}
          </div>
        )}
        {(q.can_edit || q.can_cancel) && (
          <div className="row gap mt wrap">
            {q.can_edit && <Link className="btn" to={`/request/${id}/edit`}><Pencil size={15} /> Sửa</Link>}
            {q.can_edit && <button className="btn btn-primary" onClick={() => act(() => api.post(`/requests/${id}/submit`), 'Đã gửi đề xuất')}><Send size={15} /> {q.status === 'returned' ? 'Gửi lại' : 'Gửi đề xuất'}</button>}
            {q.can_cancel && <button className="btn" onClick={() => window.confirm('Huỷ đề xuất này?') && act(() => api.post(`/requests/${id}/cancel`), 'Đã huỷ đề xuất')}><Ban size={15} /> Huỷ đề xuất</button>}
          </div>
        )}

        <div className="detail-grid mt">
          <div className="card rq-dmain">
            <Block title="Thông tin đề xuất">
              <dl className="rq-info">
                <dt>Mã đề xuất</dt><dd>#{q.id}</dd>
                <dt>Người tạo</dt><dd className="row gap-sm"><Avatar name={q.creator_name} color={q.creator_color} size={22} /><span><b>{q.creator_name}</b>{q.creator_username && <span className="muted"> @{q.creator_username}</span>}{q.creator_title && <span className="muted"> ({q.creator_title})</span>}</span></dd>
                <dt>Nhóm đề xuất</dt><dd>{q.group_name || 'Đề xuất trực tiếp'} <span className="muted">({flowLabel(q.group_flow || q.flow)})</span></dd>
                <dt>Thời gian tạo</dt><dd>{fmtDateTime(q.created_at)}</dd>
                <dt>Cập nhật gần nhất</dt><dd title={fmtDateTime(q.updated_at)}>{timeAgo(q.updated_at)}</dd>
                {q.deadline_at && q.status === 'pending' && (<><dt>Hạn xử lý</dt><dd className={q.is_overdue ? 'text-red' : ''}>{fmtDateTime(q.deadline_at)}</dd></>)}
              </dl>
              {q.fields.length > 0 && <dl className="rq-data">{q.fields.map((f) => (<div key={f.key}><dt>{f.label}</dt><dd className="pre">{fieldDisplay(f, q.data[f.key], usersById)}</dd></div>))}</dl>}
              {q.data?.leave && <LeaveSummary leave={q.data.leave} shifts={q.leave_shifts} state={q.leave_state}
                onConfirm={(note) => act(() => api.post(`/timeoff/requests/${id}/confirm`, { note }), 'Đã xác nhận đơn nghỉ')} />}
              {q.content && <><h4 className="rq-sub">Nội dung đề xuất</h4><div className="pre">{q.content}</div></>}
            </Block>

            <Block title={`Tài liệu đính kèm (${q.attachments.length})`} right={(
              <span className="row gap-xs">
                <label className="btn btn-sm"><Paperclip size={14} /> Tải file lên
                  <input type="file" multiple hidden onChange={(e) => { const fs = [...e.target.files]; e.target.value = ''; act(() => api.post(`/requests/${id}/attachments`, toFormData({}, fs)), 'Đã tải tệp lên'); }} /></label>
                {q.attachments.length > 1 && <button className="btn btn-sm" onClick={downloadAll}><Download size={14} /> Tải xuống tất cả</button>}
              </span>
            )}>
              <InlinePreview files={q.attachments} title="Xem trước tệp đính kèm" height={520} urlOf={url}
                publicUrlOf={async (f, share) => (await api.post(`/requests/${id}/attachments/${f.id}/link${share ? '?share=1' : ''}`)).url} />
              {viewing != null && (
                <FileViewer files={q.attachments} index={viewing} urlOf={url} onClose={() => setViewing(null)}
                  publicUrlOf={async (f, share) => (await api.post(`/requests/${id}/attachments/${f.id}/link${share ? '?share=1' : ''}`)).url} />
              )}
              <div className="attach-list">{q.attachments.map((a, i) => <FileChip key={a.id} file={a} onOpen={() => setViewing(i)} />)}</div>
              {!q.attachments.length && <p className="muted small">Chưa có tài liệu</p>}
            </Block>

            <Block title={`Công việc (${q.tasks?.length || 0})`}>
              <ul className="rq-tasks">
                {(q.tasks || []).map((t) => (
                  <li key={t.id}><ListTodo size={14} /><Link className="link grow" to={`/wework/task/${t.id}`}>{t.title}</Link>
                    {t.assignee_name && <span className="row gap-xs small"><Avatar name={t.assignee_name} color={t.assignee_color} size={18} />{t.assignee_name}</span>}
                    {t.due_date && <small className="muted">{fmtDate(t.due_date)}</small>}<span className="badge">{TASK_STATUS[t.status] || t.status}</span></li>
                ))}
              </ul>
              <div className="rq-task-new">
                <input className="input input-sm grow" aria-label="Tên công việc mới" value={task.title} placeholder="Tạo công việc, chọn người được giao, nhấn Enter để lưu…"
                  onChange={(e) => setTask({ ...task, title: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && addTask()} />
                <div className="rq-task-user"><UserPicker users={users} value={task.assignee_id} onChange={(v) => setTask({ ...task, assignee_id: v })} placeholder="Giao cho" /></div>
                <input className="input input-sm" type="date" aria-label="Hạn" value={task.due_date} onChange={(e) => setTask({ ...task, due_date: e.target.value })} />
                <button className="btn btn-sm" disabled={!task.title.trim()} onClick={addTask}><Plus size={14} /></button>
              </div>
            </Block>

            <Block title={`Liên kết (${q.links?.length || 0})`} right={<button className="btn btn-sm" onClick={() => setLink('')}><Link2 size={14} /> Thêm liên kết</button>}>
              {link !== null && (
                <div className="row gap-sm mb">
                  <input className="input input-sm grow" aria-label="Đề xuất liên kết" autoComplete="off" autoFocus value={link} onChange={(e) => setLink(e.target.value)} placeholder="Mã đề xuất (VD #123) hoặc dán đường dẫn…" />
                  <button className="btn btn-sm btn-primary" onClick={async () => { if (await act(() => api.post(`/requests/${id}/links`, { linked: link }), 'Đã thêm liên kết')) setLink(null); }}>Thêm</button>
                  <button className="btn btn-sm" onClick={() => setLink(null)}>Huỷ</button>
                </div>
              )}
              <ul className="rq-links">
                {(q.links || []).map((l) => (
                  <li key={l.id}><Link className="link grow" to={`/request/${l.id}`}>#{l.id} · {l.title}</Link><span className={cx('badge', STATUS[l.status]?.cls)}>{STATUS[l.status]?.label}</span>
                    <button className="icon-btn" aria-label="Bỏ liên kết" onClick={() => act(() => api.del(`/requests/${id}/links/${l.id}`), 'Đã bỏ liên kết')}><X size={14} /></button></li>
                ))}
              </ul>
              {!q.links?.length && link === null && <p className="muted small">Chưa có liên kết</p>}
            </Block>

            <Block title={`Thảo luận (${comments?.length || 0})`}>
              <CommentList base={`/requests/${id}`} comments={comments} onChanged={reloadComments} />
              {q.comments_locked ? <p className="rq-locked"><Lock size={14} /> Thảo luận này đã bị khoá</p> : <CommentBox base={`/requests/${id}`} onSent={reloadComments} />}
            </Block>
          </div>

          <aside className="rq-dside">
            <Block title={`Người xét duyệt · ${flowLabel(q.group_flow || q.flow).toLowerCase()}`}>
              <StatusSteps approvers={q.approvers} flow={q.flow} />
              {q.completed_at && <p className="small muted">Hoàn tất: {fmtDateTime(q.completed_at)}</p>}
            </Block>
            <Block title={`Người theo dõi (${q.followers.length})`} right={<button className="icon-btn" aria-label="Thêm người theo dõi" onClick={() => setAddFollowers(true)}><Plus size={15} /></button>}>
              <div className="rq-followers">{q.followers.map((f) => <span key={f.id} title={f.name}><Avatar name={f.name} color={f.color} size={28} /></span>)}</div>
              {!q.followers.length && <p className="muted small">Chưa có người theo dõi</p>}
            </Block>
            {q.automation && <AutomationCard q={q} act={act} toast={toast} />}
            <RequestAssetCard q={q} />
            <GroupGuide groupId={q.group_id} guide={q.group_guide} files={q.group_files} title="Biểu mẫu & quy trình" />
            <Block title="Hành động">
              <ol className="rq-timeline">
                {main.map((a) => (
                  <li key={a.id} className={a.action}><span className="rq-tl-date">{fmtDate(a.created_at).slice(0, 5)}<small>{fmtDateTime(a.created_at).slice(-5)}</small></span>
                    <span><b>{a.user_name}</b> <span className="muted">{a.detail}</span></span></li>
                ))}
              </ol>
            </Block>
            <Block title="Lịch sử hoạt động" defaultOpen={false}>
              <ul className="timeline">
                {activity?.map((a) => <li key={a.id}><b>{a.user_name}</b> {a.detail}<small className="muted block">{fmtDateTime(a.created_at)}</small></li>)}
              </ul>
            </Block>
          </aside>
        </div>
        {q.my_turn && <div className="rq-dock">{decideButtons}</div>}
      </div>

      {decide && (
        <Modal title={DECIDE[decide].title} onClose={() => { setDecide(null); setReason(''); }} width={480}
          footer={<><button className="btn" onClick={() => setDecide(null)}>Hủy</button>
            <button className={cx('btn', DECIDE[decide].cls)} disabled={DECIDE[decide].need && !reason.trim()} onClick={() => {
              const d = decide;
              setDecide(null);
              act(() => api.post(`/requests/${id}/decide`, { action: d, comment: reason }), `${DECIDE[d].btn} thành công`);
              setReason('');
            }}>{DECIDE[decide].btn}</button></>}>
          <Field label={DECIDE[decide].need ? 'Lý do' : 'Ý kiến (không bắt buộc)'} required={DECIDE[decide].need}>
            <textarea className="input" rows={4} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
        </Modal>
      )}
      {addFollowers && <AddFollowersModal q={q} onClose={() => setAddFollowers(false)}
        onDone={async (ids) => { setAddFollowers(false); await act(() => api.post(`/requests/${id}/followers`, { user_ids: ids }), 'Đã thêm người theo dõi'); }} />}
    </div>
  );
}
