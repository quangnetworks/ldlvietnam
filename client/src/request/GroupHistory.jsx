import { api } from '../api.js';
import { useFetch } from '../context.jsx';
import { Spinner, Empty, Avatar } from '../components/ui.jsx';
import { fmtDateTime } from '../utils.js';

export function GroupHistory() {
  const [items] = useFetch(() => api.get('/request-groups/history'), []);
  return (
    <div className="rq-page">
      <div className="rq-head"><h1>Lịch sử chỉnh sửa nhóm</h1></div>
      {!items ? <Spinner /> : !items.length ? <Empty title="Chưa có lịch sử" /> : (
        <ul className="timeline">
          {items.map((a) => <li key={a.id}><Avatar name={a.user_name} color={a.user_color} size={22} /> <b>{a.user_name}</b> {a.detail}
            <small className="muted block">{fmtDateTime(a.created_at)}</small></li>)}
        </ul>
      )}
    </div>
  );
}
