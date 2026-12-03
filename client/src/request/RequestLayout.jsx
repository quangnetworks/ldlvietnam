import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { PageOutlet } from '../components/Boundary.jsx';
import { SideToggle, useSideCollapsed } from '../components/Sidebar.jsx';
import {
  Home, Bell, BarChart3, Settings, PlusCircle, PlayCircle, LayoutGrid, Inbox, Send, Eye, Star, ChevronLeft, Search, ChevronDown,
  FolderCog, History, ListChecks, Copy, PlusSquare, Webhook, Menu,
} from 'lucide-react';
import { api } from '../api.js';
import { useApp, useFetch } from '../context.jsx';
import { AppSwitcher, UserMenu } from '../components/shell.jsx';
import { ContactsButton } from '../components/Contact.jsx';
import { cx } from '../utils.js';
import './request.css';

const RequestCtx = createContext(null);
export const useRequestApp = () => useContext(RequestCtx);

export function groupByCategory(groups) {
  const map = new Map();
  for (const g of groups || []) {
    if (!map.has(g.category)) map.set(g.category, []);
    map.get(g.category).push(g);
  }
  return [...map.entries()].map(([category, items]) => ({ category, items }));
}

function Rail({ onMenu }) {
  const { user } = useApp();
  const link = (to, Icon, title, end) => (
    <NavLink to={to} end={end} className={({ isActive }) => cx('rq-rail-link', isActive && 'active')} title={title}><Icon size={20} /></NavLink>
  );
  return (
    <nav className="rq-rail">
      <button className="rq-rail-link rq-rail-menu" onClick={onMenu} aria-label="Nhóm đề xuất"><Menu size={20} /></button>
      <Link to="/" title="Về trang chủ"><img src="/logo-rect.png" alt="LDL" className="rq-rail-logo" /></Link>
      {link('/request', Home, 'Danh sách đề xuất', true)}
      <Link to="/account/notifications" className="rq-rail-link" title="Thông báo"><Bell size={20} /></Link>
      {link('/request/reports', BarChart3, 'Báo cáo')}
      {user.role === 'admin' && link('/request/settings', Settings, 'Quản lý nhóm đề xuất')}
      <span className="rq-rail-sep" />
      {link('/request/new', PlusCircle, 'Tạo đề xuất')}
      {link('/request/guide', PlayCircle, 'Hướng dẫn')}
      <div className="grow" />
      <ContactsButton dark />
      <AppSwitcher dark />
    </nav>
  );
}

function MainSidebar({ groups, toggleStar, collapsed, onExpand }) {
  const [params] = useSearchParams();
  const location = useLocation();
  const [q, setQ] = useState('');
  const [closed, setClosed] = useState({});
  const isList = location.pathname === '/request';
  const box = params.get('box') || '';
  const gid = params.get('group_id');
  const boxLink = (key, label, Icon) => (
    <Link to={key ? `/request?box=${key}` : '/request'} className={cx('rq-link', isList && !gid && box === key && 'active')}><Icon size={16} /> <span className="nav-label">{label}</span></Link>
  );
  const filtered = (groups || []).filter((g) => !q || g.name.toLowerCase().includes(q.toLowerCase()));
  const starred = filtered.filter((g) => g.starred);
  const groupLink = (g) => (
    <div key={g.id} className={cx('rq-group', isList && gid === String(g.id) && 'active')}>
      <Link to={`/request?group_id=${g.id}`} className="rq-gdot" data-tip={g.name} aria-label={g.name} tabIndex={collapsed ? 0 : -1}>{g.name.trim()[0]?.toUpperCase()}</Link>
      <button className={cx('rq-star', g.starred && 'on')} onClick={() => toggleStar(g)} aria-label="Đánh dấu"><Star size={15} fill={g.starred ? 'currentColor' : 'none'} /></button>
      <Link to={`/request?group_id=${g.id}`} className="nav-label grow ellipsis" title={g.name}>{g.name}</Link>
    </div>
  );
  return (
    <>
      <div className="rq-user">
        <UserMenu />
      </div>
      <div className="rq-search"><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tìm kiếm tất cả" />{collapsed ? <button type="button" className="qs-expand" onClick={onExpand} aria-label="Tìm nhóm đề xuất"><Search size={16} /></button> : <Search size={15} />}</div>
      <div className="rq-nav">
        {boxLink('', 'Tất cả', LayoutGrid)}
        {boxLink('to_me', 'Gửi đến tôi', Inbox)}
        {boxLink('mine', 'Tôi gửi đi', Send)}
        {boxLink('following', 'Đang theo dõi', Eye)}
      </div>
      {starred.length > 0 && (
        <div className="rq-cat"><div className="rq-cat-title">Quan trọng</div>{starred.map(groupLink)}</div>
      )}
      {groupByCategory(filtered).map(({ category, items }) => (
        <div key={category} className="rq-cat">
          <button className="rq-cat-title" aria-expanded={!closed[category]} onClick={() => setClosed({ ...closed, [category]: !closed[category] })}>
            {category} <ChevronDown size={13} className={cx('rq-cat-chev', closed[category] && 'closed')} aria-hidden="true" />
          </button>
          {(!closed[category] || collapsed) && items.map(groupLink)}
        </div>
      ))}
    </>
  );
}

function SettingsSidebar() {
  const link = (to, Icon, label, end = true) => (
    <NavLink to={to} end={end} className={({ isActive }) => cx('rq-link', isActive && 'active')}><Icon size={16} /> <span className="nav-label">{label}</span></NavLink>
  );
  return (
    <>
      <Link to="/request" className="rq-back"><ChevronLeft size={16} /> <span className="nav-label">Trang chủ</span></Link>
      <div className="rq-nav">
        {link('/request/settings', LayoutGrid, 'Tất cả nhóm đề xuất')}
        {link('/request/settings/all-requests', FolderCog, 'Tất cả đề xuất hệ thống')}
        {link('/request/settings/history', History, 'Lịch sử chỉnh sửa nhóm')}
        {link('/request/settings/webhooks', Webhook, 'Webhook')}
        {link('/request/settings/bulk', ListChecks, 'Tác vụ hàng loạt')}
        {link('/request/settings/templates', Copy, 'Tạo nhóm từ mẫu')}
        {link('/request/settings/group/new', PlusSquare, 'Tạo nhóm đề xuất')}
      </div>
    </>
  );
}

export default function RequestLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const [collapsed, toggleCollapsed] = useSideCollapsed();
  const [side, setSide] = useState(false);
  useEffect(() => setSide(false), [location.key]);
  const [version, setVersion] = useState(0);
  const [groups, reloadGroups] = useFetch(() => api.get('/request-groups'), [version]);
  const [counts, reloadCounts] = useFetch(() => api.get('/request/counts'), [version, location.key]);
  const settings = location.pathname.startsWith('/request/settings');
  const bump = useCallback(() => setVersion((v) => v + 1), []);
  const toggleStar = async (g) => {
    await api.post(`/request-groups/${g.id}/star`);
    reloadGroups();
  };
  const ctx = useMemo(() => ({ groups: groups || [], reloadGroups, counts, reloadCounts, bump, version, navigate }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [groups, counts, version]);
  return (
    <RequestCtx.Provider value={ctx}>
      <div className={cx('rq ui-modern', collapsed && 'side-collapsed')}>
        <Rail onMenu={() => setSide(!side)} />
        {side && <div className="side-backdrop" onClick={() => setSide(false)} />}
        <aside className={cx('rq-side side-area', side && 'open')}>
          {settings ? <SettingsSidebar /> : <MainSidebar groups={groups} toggleStar={toggleStar} collapsed={collapsed} onExpand={toggleCollapsed} />}
          <SideToggle collapsed={collapsed} onToggle={toggleCollapsed} />
        </aside>
        <main className="rq-main"><PageOutlet /></main>
      </div>
    </RequestCtx.Provider>
  );
}
