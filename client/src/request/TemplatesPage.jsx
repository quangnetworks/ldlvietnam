import { useNavigate } from 'react-router-dom';
import { foldVi } from '../components/ui.jsx';
import { cx } from '../utils.js';
import { useRequestApp } from './RequestLayout.jsx';
import { flowLabel } from './fields.jsx';
import { TEMPLATES, TEMPLATE_CATEGORIES } from './templates.js';

export function TemplatesPage() {
  const navigate = useNavigate();
  const { groups } = useRequestApp();
  const have = new Set((groups || []).map((g) => foldVi(g.name)));
  return (
    <div className="rq-page">
      <div className="rq-head"><div className="grow"><h1>Tạo nhóm từ mẫu</h1><p className="muted">{TEMPLATES.length} mẫu cho công ty phân phối. Chọn một mẫu, sau đó chọn người duyệt và lưu.</p></div></div>
      {TEMPLATE_CATEGORIES.map((cat) => (
        <div key={cat} className="rq-choose-cat">
          <h4>{cat}</h4>
          <div className="rq-choose-grid">
            {TEMPLATES.filter((t) => t.category === cat).map((t) => (
              <button key={t.name} className={cx('rq-choose', have.has(foldVi(t.name)) && 'used')} onClick={() => navigate('/request/settings/group/new', { state: { template: t } })}>
                <b>{t.name}{have.has(foldVi(t.name)) && <span className="rq-used-tag">Đã có</span>}</b>
                <small className="muted">{t.fields.length} trường · {flowLabel(t.flow)}{t.sla_hours ? ` · xử lý trong ${t.sla_hours} giờ` : ''}</small>
                {t.description && <small>{t.description}</small>}
                <small className="muted">{t.fields.map((x) => x.label).join(', ')}</small>
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
