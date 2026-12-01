import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Paperclip, Search, Star, Lock, FileText } from 'lucide-react';
import { api, toFormData } from '../api.js';
import { useApp, useToast } from '../context.jsx';
import { Field, UserPicker, FileChip, Spinner, Avatar } from '../components/ui.jsx';
import { useRequestApp, groupByCategory } from './RequestLayout.jsx';
import GroupGuide from './GroupGuide.jsx';
import { LeavePicker, LeaveRules } from '../hrm/LeavePicker.jsx';
import { FieldInput, flowLabel, stepNote } from './fields.jsx';
import { cx, fmtDateTime } from '../utils.js';

/** "Đề xuất trực tiếp": không thuộc nhóm, người tạo tự chọn người duyệt (Base Request). */
const DIRECT = { id: null, name: 'Đề xuất trực tiếp', category: 'Không thuộc nhóm', description: '', fields: [], approvers: [], followers: [], files: [], custom_approvers: true, flow: 'sequential' };

/** Thẻ một nhóm đề xuất trong màn hình chọn nhóm. */
function ChooseCard({ g, onPick }) {
  return (
    <button className="rq-choose" onClick={() => onPick(g.id)}>
      <b>{g.starred && <Star size={13} className="starred" fill="currentColor" aria-label="Quan trọng" />} {g.name}</b>
      <small className="muted">{g.description || 'Không có mô tả'}</small>
      <span className="rq-choose-meta">
        {g.visibility === 'private' && <span><Lock size={12} /> Riêng tư</span>}
        <span>{flowLabel(g.flow)}</span>
        {g.sla_hours ? <span>SLA {g.sla_hours} giờ</span> : null}
        {(g.file_count > 0 || g.has_guide) && <span className="rq-choose-guide"><FileText size={12} /> Có biểu mẫu{g.file_count ? ` (${g.file_count} tệp)` : ''}</span>}
      </span>
    </button>
  );
}

function GroupChooser({ onPick }) {
  const { groups } = useRequestApp();
  const [q, setQ] = useState('');
  const list = groups.filter((g) => !q || `${g.name} ${g.category}`.toLowerCase().includes(q.toLowerCase()));
  const starred = list.filter((g) => g.starred);
  return (
    <div className="rq-page">
      <div className="rq-head"><div className="grow"><h1>Tạo đề xuất</h1><p className="muted">Chọn loại đề xuất bạn muốn gửi</p></div>
        <div className="rq-searchbox"><input type="search" aria-label="Tìm nhóm đề xuất" autoComplete="off" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tìm nhóm đề xuất…" /><Search size={15} /></div>
      </div>
      {starred.length > 0 && (
        <div className="rq-choose-cat">
          <h2>Hay dùng</h2>
          <div className="rq-choose-grid">{starred.map((g) => <ChooseCard key={g.id} g={g} onPick={onPick} />)}</div>
        </div>
      )}
      <div className="rq-choose-cat">
        <h2>Không thuộc nhóm</h2>
        <div className="rq-choose-grid">
          <button className="rq-choose" onClick={() => onPick('direct')}><b>Đề xuất trực tiếp</b><small className="muted">Gửi thẳng tới người duyệt bạn chọn (lần lượt), không theo nhóm đề xuất</small></button>
        </div>
      </div>
      {groupByCategory(list).map(({ category, items }) => (
        <div key={category} className="rq-choose-cat">
          <h2>{category}</h2>
          <div className="rq-choose-grid">{items.map((g) => <ChooseCard key={g.id} g={g} onPick={onPick} />)}</div>
        </div>
      ))}
      {!list.length && <p className="muted">{q ? 'Không tìm thấy nhóm đề xuất phù hợp. Thử từ khoá khác.' : 'Không có nhóm đề xuất nào đang mở. Liên hệ quản trị viên.'}</p>}
    </div>
  );
}

export default function RequestForm() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const toast = useToast();
  const { users, user } = useApp();
  const { bump } = useRequestApp();
  const [groupId, setGroupId] = useState(params.get('group_id') ? Number(params.get('group_id')) : null);
  // Timeoff › Tạo hộ đề xuất: đơn nghỉ tạo cho nhân sự khác
  const behalf = Number(params.get('on_behalf_of')) || null;
  const [group, setGroup] = useState(null);
  const [form, setForm] = useState({ title: '', content: '', data: {}, approvers: [], followers: [] });
  const [existing, setExisting] = useState(null);
  const [files, setFiles] = useState([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  // Tên đề xuất: "Tên nhân viên - …" — tiền tố là tên người tạo, người dùng chỉ nhập phần sau
  const behalfUser = behalf ? users.find((u) => u.id === behalf) : null;
  const prefix = `${existing?.creator_name || behalfUser?.name || user.name} - `;
  const stripPrefix = (t, p) => { let x = String(t || ''); while (p && x.toLowerCase().startsWith(p.toLowerCase())) x = x.slice(p.length); return x.trim(); };

  useEffect(() => {
    if (!id) return;
    api.get(`/requests/${id}`).then((q) => {
      setExisting(q);
      setGroupId(q.group_id || 'direct');
      setForm({
        title: stripPrefix(q.title, `${q.creator_name} - `), content: q.content || '', data: q.data || {},
        approvers: q.approvers.map((a) => a.user_id), followers: q.followers.map((f) => f.id),
      });
    }).catch((e) => setErr(e.message));
  }, [id]);
  useEffect(() => {
    if (!groupId) return;
    if (groupId === 'direct') { setGroup(DIRECT); if (!id) setForm((f) => ({ ...f, title: f.title || '' })); return; }
    api.get(`/request-groups/${groupId}`).then((g) => {
      setGroup(g);
      if (!id) setForm((f) => ({ ...f, title: f.title || g.name, followers: g.followers.map((x) => x.user_id) }));
    }).catch((e) => setErr(e.message));
  }, [groupId, id]);

  // xem trước luồng duyệt theo chặng (quản lý trực tiếp của người tạo → phòng ban → người duyệt cuối)
  const extraKey = group ? form.approvers.filter((x) => !group.approvers.some((a) => a.user_id === x)).join(',') : '';
  const [plan, setPlan] = useState(null);
  useEffect(() => {
    if (!group?.id) { setPlan(null); return; }
    api.get(`/request-groups/${group.id}/plan`, { extra: extraKey || undefined }).then(setPlan).catch(() => setPlan(null));
  }, [group, extraKey]);

  if (!groupId) return <GroupChooser onPick={setGroupId} />;
  if (!group || (id && !existing)) return <div className="rq-page">{err ? <div className="alert alert-error">{err}</div> : <Spinner />}</div>;

  const fixed = group.approvers.map((a) => a.user_id);
  const extra = form.approvers.filter((x) => !fixed.includes(x));
  const planSteps = plan?.steps || [];
  const setData = (k, v) => setForm({ ...form, data: { ...form.data, [k]: v } });
  // nhóm nghỉ kiểu mới (không có trường Từ ngày / Đến ngày): chọn ngày × ca
  const shiftPicker = !!group.leave && !group.fields.some((f) => f.key === 'from');
  const submit = async (draft) => {
    setErr('');
    for (const f of group.fields) {
      const v = form.data[f.key];
      if (!draft && f.required && (v === undefined || v === '' || v === null || v === false)) return setErr(`Vui lòng nhập "${f.label}"`);
    }
    if (!draft && shiftPicker && !(form.data.items || []).length) return setErr('Vui lòng chọn ngày nghỉ');
    if (!draft && !planSteps.length && !fixed.length && !extra.length) return setErr('Vui lòng chọn ít nhất một người duyệt');
    setBusy(true);
    try {
      const body = { group_id: group.id || undefined, direct: group.id ? undefined : 1, title: form.title, content: form.content, data: JSON.stringify(form.data),
        approvers: extra, followers: form.followers };
      let q;
      if (id) q = await api.put(`/requests/${id}`, toFormData({ ...body, approvers: [...fixed, ...extra], submit: draft ? '' : 1 }, files));
      else q = await api.post('/requests', toFormData({ ...body, draft: draft ? 1 : '', on_behalf_of: behalf || undefined }, files));
      toast(draft ? 'Đã lưu nháp đề xuất' : 'Đã gửi đề xuất');
      bump();
      navigate(`/request/${q.id}`);
    } catch (e) {
      setErr(e.message);
      setBusy(false);
    }
  };

  const actions = (
    <>
      <button className="btn" disabled={busy} onClick={() => submit(true)}>Lưu nháp</button>
      <button className="btn btn-primary" disabled={busy} onClick={() => submit(false)}>{busy ? 'Đang gửi…' : existing?.status === 'returned' ? 'Gửi lại' : 'Gửi đề xuất'}</button>
    </>
  );
  return (
    <div className="rq-page rq-formpage">
      <div className="rq-head">
        <button className="icon-btn" onClick={() => (id ? navigate(-1) : setGroupId(null))} aria-label="Quay lại"><ArrowLeft size={18} /></button>
        <div className="grow"><small className="muted">{group.category}</small><h1>{id ? 'Sửa đề xuất' : group.name}</h1></div>
        <div className="rq-form-actions">{actions}</div>
      </div>
      {err && <div className="alert alert-error">{err}</div>}
      {behalfUser && !id && <div className="alert alert-info">Tạo hộ đề xuất cho <b>{behalfUser.name}</b>. Luồng duyệt và quỹ nghỉ tính theo người này.</div>}
      {existing?.status === 'returned' && (
        <div className="alert">Đề xuất bị trả lại: {existing.approvers.find((a) => a.status === 'returned')?.comment}</div>
      )}
      <div className="form-layout">
        <div className="card">
          {group.description && <p className="muted">{group.description}</p>}
          <GroupGuide groupId={group.id} guide={group.guide} files={group.files} className="rq-guide-inline" title="Đọc trước khi làm đề xuất: biểu mẫu & quy trình" />
          <div className="form-grid one">
            <Field label="Tên đề xuất" required hint="Định dạng: Tên nhân viên - Đề xuất … (tên nhân viên được thêm tự động)">
              <div className="input-prefix"><span className="input-prefix-text" title={prefix}>{prefix}</span>
                <input className="input" value={form.title} placeholder={group.name}
                  onChange={(e) => { const v = e.target.value; setForm({ ...form, title: v.toLowerCase().startsWith(prefix.toLowerCase()) ? v.slice(prefix.length) : v }); }} /></div>
            </Field>
            {group.leave && <LeaveRules policy={group.leave} />}
            {shiftPicker && (
              <Field label="Ngày nghỉ và ca" required hint="Tick ca nghỉ trong ngày; không tick = nghỉ cả ngày. Chủ nhật, ngày lễ không tính.">
                <LeavePicker shifts={group.shifts} saturday={group.leave.saturday || (group.leave.count_saturday ? 'full' : 'off')} value={form.data.items} onChange={(v) => setData('items', v)} />
              </Field>
            )}
            {group.fields.map((f) => (
              <Field key={f.key} label={f.label} required={f.required}>
                <FieldInput field={f} value={form.data[f.key]} onChange={(v) => setData(f.key, v)} users={users} />
              </Field>
            ))}
            <Field label="Nội dung đề xuất"><textarea className="input" rows={4} placeholder="Thông tin này sẽ được gửi tới người xét duyệt" value={form.content} onChange={(e) => setForm({ ...form, content: e.target.value })} /></Field>
            <div>
              <span className="field-label">Tệp đính kèm</span>
              <div className="file-list">
                {existing?.attachments.map((a) => <FileChip key={a.id} file={a} />)}
                {files.map((f, i) => <FileChip key={i} file={f} onRemove={() => setFiles(files.filter((_, j) => j !== i))} />)}
                <label className="btn btn-sm"><Paperclip size={14} /> Đính kèm tệp
                  <input type="file" multiple hidden onChange={(e) => { setFiles([...files, ...e.target.files]); e.target.value = ''; }} /></label>
              </div>
            </div>
          </div>
        </div>
        <div className="card">
          <h3 className="card-title">Luồng duyệt <span className="muted">({flowLabel(group.flow).toLowerCase()})</span></h3>
          {plan?.no_manager && <p className="muted small">Bạn không có quản lý trực tiếp, đề xuất đi thẳng tới các bước tiếp theo.</p>}
          {planSteps.length > 0 && <StagedFlow steps={planSteps} preview />}
          {group.custom_approvers ? (
            <Field label={group.approvers.length ? 'Người duyệt linh động (thêm)' : 'Người duyệt linh động (Flexible Approver) — theo thứ tự'} required={!group.approvers.length}>
              <UserPicker users={users} multiple exclude={[...fixed, user.id]} value={extra}
                onChange={(v) => setForm({ ...form, approvers: [...fixed, ...v] })} placeholder="Chọn người duyệt" />
            </Field>
          ) : !group.approvers.length && <p className="text-red small">Nhóm chưa cấu hình người duyệt.</p>}
          {group.sla_hours && <p className="muted small">Thời hạn xử lý (SLA): {group.sla_hours} giờ kể từ khi gửi.</p>}
          <h3 className="card-title">Người theo dõi</h3>
          <UserPicker users={users} multiple value={form.followers} onChange={(v) => setForm({ ...form, followers: v })} placeholder="Thêm người theo dõi" />
        </div>
      </div>
      <div className="rq-dock">{actions}</div>
    </div>
  );
}

export const STAGE_LABEL = { manager: 'Quản lý trực tiếp', dept: 'Phòng ban / người duyệt liên quan', final: 'Người duyệt cuối cùng' };

/** Luồng duyệt chia theo chặng: Quản lý trực tiếp → Phòng ban liên quan → Người duyệt cuối cùng. */
function StagedFlow({ steps, preview, flow }) {
  const groups = [];
  for (const a of steps) {
    const key = a.stage || 'dept';
    if (!groups.length || groups[groups.length - 1].key !== key) groups.push({ key, items: [] });
    groups[groups.length - 1].items.push(a);
  }
  return (
    <div className="stage-flow">
      {groups.map((g, gi) => (
        <div key={`${g.key}${gi}`} className={cx('stage', `stage-${g.key}`)}>
          <div className="stage-title"><span className="stage-no">{gi + 1}</span> {STAGE_LABEL[g.key]}</div>
          <ol className="approval-flow">
            {g.items.map((a) => (
              <li key={a.user_id} className={cx(preview ? 'pending' : a.status)}>
                <Avatar name={a.name} color={a.color} size={28} />
                <div className="grow"><b>{a.name}</b><small className="muted block">{stepNote(a, steps, flow)}{a.title ? ` · ${a.title}` : ''}{!preview && a.acted_at ? ` · ${fmtDateTime(a.acted_at)}` : ''}</small>
                  {!preview && a.comment && <div className="small pre">“{a.comment}”</div>}</div>
                {!preview && (
                  <span className={cx('small', { approved: 'text-green', rejected: 'text-red', returned: 'text-red' }[a.status] || 'muted')}>
                    {{ approved: 'Đã chấp thuận', rejected: 'Từ chối', returned: 'Trả lại', skipped: 'Không cần duyệt', pending: 'Chờ duyệt' }[a.status]}
                  </span>
                )}
              </li>
            ))}
          </ol>
        </div>
      ))}
    </div>
  );
}

export function StatusSteps({ approvers, flow }) {
  if (approvers.some((a) => a.stage)) return <StagedFlow steps={approvers} flow={flow} />;
  return (
    <ol className="approval-flow">
      {approvers.map((a) => (
        <li key={a.user_id} className={cx(a.status)}>
          <Avatar name={a.name} color={a.color} size={30} />
          <div className="grow"><b>{a.name}</b><small className="muted block">{stepNote(a, approvers, flow)}{a.title ? ` · ${a.title}` : ''}</small>
            {a.comment && <div className="small pre">“{a.comment}”</div>}</div>
          <span className={cx('small', { approved: 'text-green', rejected: 'text-red', returned: 'text-red' }[a.status] || 'muted')}>
            {{ approved: 'Đã chấp thuận', rejected: 'Từ chối', returned: 'Trả lại', skipped: 'Không cần duyệt', pending: 'Chờ duyệt' }[a.status]}
          </span>
        </li>
      ))}
    </ol>
  );
}
