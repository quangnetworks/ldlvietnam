import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Search, ChevronDown, Pencil, Plus, Trash2, User, Users, Copy, ListOrdered, Boxes, Lock } from 'lucide-react';
import { api } from '../api.js';
import { useFetch, useToast } from '../context.jsx';
import { Field, Spinner, Dropdown, MenuItem, Empty, Modal } from '../components/ui.jsx';
import { useDebounced } from '../components/shell.jsx';
import { cx } from '../utils.js';
import { useRequestApp, groupByCategory } from './RequestLayout.jsx';
import { flowLabel } from './fields.jsx';
import { GroupTools } from './GroupTools.jsx';

const FLOW_ICON = { any: User, sequential: ListOrdered, parallel: Users, blocks: Boxes };
const FlowLabel = ({ flow }) => {
  const Icon = FLOW_ICON[flow] || ListOrdered;
  return <span className="rq-flow"><Icon size={12} /> {flowLabel(flow)}</span>;
};
export function GroupsAdmin({ bulk = false }) {
  const { reloadGroups } = useRequestApp();
  const toast = useToast();
  const navigate = useNavigate();
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const [groups, reload, loading] = useFetch(() => api.get('/request-groups', { manage: 1, status, q: dq }), [status, dq]);
  const [selected, setSelected] = useState([]);
  const [closed, setClosed] = useState({});
  const [moveOpen, setMoveOpen] = useState(false);
  const [cat, setCat] = useState('');
  const refresh = () => { reload(); reloadGroups(); setSelected([]); };
  const bulkAct = async (action, extra = {}) => {
    if (action === 'delete' && !window.confirm(`Xoá ${selected.length} nhóm đề xuất? Các đề xuất đã tạo vẫn được giữ lại.`)) return;
    try {
      const r = await api.post('/request-groups/bulk', { ids: selected, action, ...extra });
      toast(`Đã cập nhật ${r.affected} nhóm đề xuất`);
      refresh();
    } catch (e) { toast(e.message, 'error'); }
  };
  const duplicate = async (g) => {
    try {
      const r = await api.post(`/request-groups/${g.id}/duplicate`);
      toast(`Đã nhân bản "${g.name}" (đang tạm đóng)`);
      navigate(`/request/settings/group/${r.id}`);
    } catch (e) { toast(e.message, 'error'); }
  };
  const toggleOne = async (g) => {
    await api.post('/request-groups/bulk', { ids: [g.id], action: g.active ? 'disable' : 'enable' });
    refresh();
  };
  const all = groups || [];
  const allSelected = all.length > 0 && selected.length === all.length;
  const sel = (id) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  return (
    <div className="rq-page">
      <div className="rq-head">
        <div className="grow">
          <h1>{bulk ? 'Tác vụ hàng loạt' : 'Quản lý nhóm đề xuất'}</h1>
          <div className="rq-tabs">
            {[['', 'Tất cả'], ['active', 'Đang khả dụng'], ['paused', 'Đang tạm đóng']].map(([k, l]) => (
              <button key={k} className={cx(status === k && 'active')} onClick={() => setStatus(k)}>{l}</button>
            ))}
          </div>
        </div>
        <div className="rq-actions">
          <div className="rq-searchbox"><input type="search" aria-label="Tìm nhóm đề xuất" autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tìm nhóm đề xuất…" /><Search size={15} /></div>
          <GroupTools selected={selected} groups={all} onDone={refresh} />
          <Dropdown align="right" trigger={(o, t) => <button className="btn btn-primary" onClick={t}>Tạo nhóm đề xuất <ChevronDown size={14} /></button>}>
            <MenuItem icon={Plus} onClick={() => navigate('/request/settings/group/new')}>Tạo nhóm mới</MenuItem>
            <MenuItem icon={Copy} onClick={() => navigate('/request/settings/templates')}>Tạo từ mẫu</MenuItem>
          </Dropdown>
        </div>
      </div>
      <div className="rq-card rq-selectall">
        <label className="check"><input type="checkbox" checked={allSelected} onChange={() => setSelected(allSelected ? [] : all.map((g) => g.id))} /> Chọn tất cả nhóm</label>
        {selected.length > 0 && (
          <div className="row gap-sm wrap">
            <b>Đã chọn {selected.length}</b>
            <button className="btn btn-sm" onClick={() => bulkAct('enable')}>Mở</button>
            <button className="btn btn-sm" onClick={() => bulkAct('disable')}>Tạm đóng</button>
            <button className="btn btn-sm" onClick={() => setMoveOpen(true)}>Chuyển danh mục</button>
            <button className="btn btn-sm btn-danger-ghost" onClick={() => bulkAct('delete')}><Trash2 size={14} /> Xoá</button>
          </div>
        )}
      </div>
      {loading && !groups ? <Spinner /> : groupByCategory(all).map(({ category, items }) => (
        <div key={category} className="rq-card">
          <button className="rq-card-head" onClick={() => setClosed({ ...closed, [category]: !closed[category] })}>
            <ChevronDown size={16} style={{ transform: closed[category] ? 'rotate(-90deg)' : '' }} />
            <span><b>{category}</b><small className="muted block">{items.length} nhóm đề xuất</small></span>
          </button>
          {!closed[category] && (
            <table className="rq-table">
              <thead><tr><th style={{ width: 36 }} /><th>Tên nhóm đề xuất</th><th>Quy trình</th><th>SLA (giờ)</th><th>Trạng thái</th><th /></tr></thead>
              <tbody>
                {items.map((g) => (
                  <tr key={g.id}>
                    <td><input type="checkbox" checked={selected.includes(g.id)} onChange={() => sel(g.id)} /></td>
                    <td><Link to={`/request/settings/group/${g.id}`} className="rq-gname">{g.name}</Link>
                      {g.visibility === 'private' && <span className="badge badge-gray rq-private" title="Chỉ phòng ban / thành viên được chỉ định"><Lock size={10} /> Riêng tư</span>}
                      <small className="muted block">{g.description || 'Không có mô tả'} · {g.request_count} đề xuất{g.file_count ? ` · ${g.file_count} biểu mẫu / quy trình` : ''}</small></td>
                    <td><FlowLabel flow={g.flow} /></td>
                    <td>{g.sla_hours ? <b>{g.sla_hours} <span className="muted">(h)</span></b> : <span className="muted">Không</span>}</td>
                    <td><label className="switch"><input type="checkbox" checked={g.active} onChange={() => toggleOne(g)} /><span /></label></td>
                    <td><div className="row gap-xs nowrap">
                      <Link to={`/request/settings/group/${g.id}`} className="btn btn-sm"><Pencil size={13} /> Sửa</Link>
                      <button className="icon-btn sm" title="Nhân bản nhóm" aria-label="Nhân bản nhóm" onClick={() => duplicate(g)}><Copy size={14} /></button>
                    </div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ))}
      {groups && !groups.length && <Empty title="Không có nhóm đề xuất nào" />}
      {moveOpen && (
        <Modal title="Chuyển danh mục" onClose={() => setMoveOpen(false)} width={420}
          footer={<><button className="btn" onClick={() => setMoveOpen(false)}>Hủy</button>
            <button className="btn btn-primary" disabled={!cat.trim()} onClick={() => { bulkAct('category', { category: cat }); setMoveOpen(false); }}>Chuyển</button></>}>
          <Field label="Tên danh mục"><input className="input" list="rq-cats" autoFocus value={cat} onChange={(e) => setCat(e.target.value)} /></Field>
          <datalist id="rq-cats">{[...new Set(all.map((g) => g.category))].map((c) => <option key={c} value={c} />)}</datalist>
        </Modal>
      )}
    </div>
  );
}
