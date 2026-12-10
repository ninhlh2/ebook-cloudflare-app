import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { BrowserRouter, Link, Navigate, Route, Routes, useNavigate, useParams } from 'react-router-dom'
import './App.css'

const API = import.meta.env.VITE_API_URL || ''
type Book = { id: string; title: string; authors?: string; description?: string; file_size?: number; progress_percentage?: number }
type User = { id: string; email: string; role: 'admin' | 'user' }

async function api(path: string, init?: RequestInit) {
  const response = await fetch(`${API}${path}`, { ...init, credentials: 'include' })
  if (!response.ok) throw new Error(await response.text())
  return response
}

function Auth({ onAuthenticated }: { onAuthenticated: (user: User) => void }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setError('')
    try {
      await api(`/api/v1/auth/${mode}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) })
      const me = await api('/api/v1/auth/me').then((r) => r.json())
      onAuthenticated(me)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không thể kết nối')
    } finally { setBusy(false) }
  }
  return <main className="auth-shell"><section className="auth-visual"><div className="brand-mark">E</div><div><p className="eyebrow">THƯ VIỆN CÁ NHÂN</p><h1>Cuốn sách tiếp theo,<br/>ngay trong tầm tay.</h1><p>Đọc, lưu vị trí và đồng bộ thư viện của bạn trên mọi thiết bị.</p></div></section><section className="auth-panel"><form onSubmit={submit}><div className="mobile-brand"><span>E</span><strong>EPUB</strong></div><p className="eyebrow">{mode === 'login' ? 'CHÀO MỪNG TRỞ LẠI' : 'BẮT ĐẦU MỚI'}</p><h2>{mode === 'login' ? 'Đăng nhập' : 'Tạo tài khoản'}</h2><label>Email<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" required /></label><label>Mật khẩu<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Tối thiểu 12 ký tự" required minLength={12} /></label>{error && <p className="error">{error}</p>}<button className="primary" disabled={busy}>{busy ? 'Đang xử lý...' : mode === 'login' ? 'Đăng nhập' : 'Tạo tài khoản'}</button><button type="button" className="text-button" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>{mode === 'login' ? 'Chưa có tài khoản? Tạo ngay' : 'Đã có tài khoản? Đăng nhập'}</button></form></section></main>
}

function Sidebar({ user, onLogout }: { user: User; onLogout: () => void }) {
  return <aside className="sidebar"><div className="sidebar-brand"><div className="brand-mark small">E</div><strong>EPUB</strong></div><nav><Link to="/" className="nav-item active"><span>▦</span>Thư viện</Link>{user.role === 'admin' && <Link to="/admin" className="nav-item"><span>◉</span>Quản trị</Link>}</nav><div className="profile"><div className="avatar">{user.email.slice(0, 2).toUpperCase()}</div><div><strong>{user.email}</strong><small>{user.role === 'admin' ? 'Quản trị viên' : 'Người dùng'}</small></div><button onClick={onLogout} title="Đăng xuất">↗</button></div></aside>
}

function Library({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [books, setBooks] = useState<Book[]>([]); const [title, setTitle] = useState(''); const [file, setFile] = useState<File | null>(null); const [query, setQuery] = useState(''); const [uploading, setUploading] = useState(false)
  const load = async () => { const r = await api(`/api/v1/books${query ? `?q=${encodeURIComponent(query)}` : ''}`); const data = await r.json(); const items = data.books as Book[]; setBooks(items); const missing = items.filter((book) => !book.authors).slice(0, 5); await Promise.all(missing.map((book) => api(`/api/v1/books/${book.id}/metadata`, { method: 'POST' }).catch(() => null))); if (missing.length) { const refreshed = await api(`/api/v1/books${query ? `?q=${encodeURIComponent(query)}` : ''}`); setBooks((await refreshed.json()).books) } }
  useEffect(() => { load().catch(() => undefined) }, [query])
  const upload = async (event: FormEvent) => { event.preventDefault(); if (!file) return; setUploading(true); try { const form = new FormData(); form.append('file', file); form.append('title', title); await api('/api/v1/books', { method: 'POST', body: form }); setTitle(''); setFile(null); await load() } finally { setUploading(false) } }
  const remove = async (id: string) => { if (!confirm('Xóa sách này khỏi thư viện?')) return; await api(`/api/v1/books/${id}`, { method: 'DELETE' }); await load() }
  return <div className="app-shell"><Sidebar user={user} onLogout={onLogout}/><main className="content"><header className="content-header"><div><p className="eyebrow">TỦ SÁCH CỦA BẠN</p><h1>Thư viện</h1></div><label className="search"><span>⌕</span><input placeholder="Tìm tên hoặc tác giả" value={query} onChange={(e) => setQuery(e.target.value)} /></label></header><form className="upload-card" onSubmit={upload}><div className="upload-icon">＋</div><div><strong>Thêm EPUB mới</strong><p>{file ? file.name : 'Chọn file EPUB từ thiết bị của bạn'}</p></div><input className="title-input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Tên sách tùy chọn"/><label className="file-button">Chọn file<input type="file" accept=".epub,application/epub+zip" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label><button className="primary compact" disabled={!file || uploading}>{uploading ? 'Đang tải...' : 'Tải lên'}</button></form><section className="book-grid">{books.map((book) => <article className="book-card" key={book.id}><div className="cover"><img src={`/api/v1/books/${book.id}/cover`} alt={`Bìa ${book.title}`} onError={(event)=>{event.currentTarget.style.display='none';const fallback=event.currentTarget.nextElementSibling as HTMLElement|null;if(fallback)fallback.style.display='grid'}}/><span>{book.title.charAt(0).toUpperCase()}</span></div><div className="book-info"><h2>{book.title}</h2><p>{book.authors || 'Không rõ tác giả'}</p><div className="progress-row"><div className="progress-track"><span style={{width: `${Math.max(0, Math.min(100, ((book.progress_percentage ?? 0) <= 1 ? (book.progress_percentage ?? 0) * 100 : (book.progress_percentage ?? 0))))}%`}} /></div><strong>{Math.round(((book.progress_percentage ?? 0) <= 1 ? (book.progress_percentage ?? 0) * 100 : (book.progress_percentage ?? 0)))}%</strong></div><div className="book-actions"><Link className="read-button" to={`/read/${book.id}`}>Đọc ngay</Link><button className="icon-button" onClick={() => remove(book.id)}>×</button></div></div></article>)}</section></main></div>
}

function Admin({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [users, setUsers] = useState<Array<{ id:string;email:string;role:'admin'|'user';book_count:number }>>([])
  useEffect(() => { api('/api/v1/admin/users').then((r) => r.json()).then((d) => setUsers(d.users)).catch(() => undefined) }, [])
  const changeRole = async (id: string, role: 'admin' | 'user') => { await api(`/api/v1/admin/users/${id}/role`, { method: 'PATCH', headers: {'Content-Type':'application/json'}, body: JSON.stringify({role}) }); setUsers((items) => items.map((item) => item.id === id ? {...item, role} : item)) }
  return <div className="app-shell"><Sidebar user={user} onLogout={onLogout}/><main className="content"><header className="content-header"><div><p className="eyebrow">HỆ THỐNG</p><h1>Quản trị</h1></div></header><section className="admin-table"><header><span>Tài khoản</span><span>Sách</span><span>Vai trò</span></header>{users.map((item) => <div className="admin-row" key={item.id}><div className="account"><div className="avatar">{item.email[0].toUpperCase()}</div><strong>{item.email}</strong></div><span>{item.book_count}</span><select value={item.role} onChange={(e) => changeRole(item.id, e.target.value as 'admin'|'user')}><option value="user">Người dùng</option><option value="admin">Quản trị viên</option></select></div>)}</section></main></div>
}

function Reader() { const { id } = useParams(); const navigate = useNavigate(); useEffect(() => { let disposed=false; (async()=>{const [fileResponse,p]=await Promise.all([api(`/api/v1/books/${id}/file`),api(`/api/v1/books/${id}/position`).then(x=>x.json())]); const buffer=await fileResponse.arrayBuffer(); if(disposed)return; const viewer=document.getElementById('epub-viewer'); if(viewer instanceof HTMLIFrameElement){viewer.onload=()=>viewer.contentWindow?.postMessage({type:'epub-arraybuffer',buffer,position:p.cfi||''},'*');viewer.src='/viewer/index.html'}})().catch(()=>navigate('/')); return()=>{disposed=true}},[id,navigate]); useEffect(()=>{const on=(e:MessageEvent)=>{if(e.origin!==window.location.origin)return;const d=e.data as {type?:string;cfi?:string;percentage?:number};if(d.type==='epub-position'&&id)api(`/api/v1/books/${id}/position`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({cfi:d.cfi,percentage:d.percentage,document_hash:id})}).catch(()=>undefined)};window.addEventListener('message',on);return()=>window.removeEventListener('message',on)},[id]); return <main className="reader"><button className="reader-library" onClick={()=>navigate('/')}><span>‹</span><strong>Thư viện</strong></button><iframe id="epub-viewer" title="EPUB reader" sandbox="allow-scripts allow-same-origin allow-downloads"/></main> }

function App() { const [authenticated,setAuthenticated]=useState<boolean|null>(null); const [user,setUser]=useState<User|null>(null); useEffect(()=>{api('/api/v1/auth/me').then(r=>r.json()).then(u=>{setUser(u);setAuthenticated(true)}).catch(()=>setAuthenticated(false))},[]); const logout=async()=>{await api('/api/v1/auth/logout',{method:'POST'}).catch(()=>undefined);setUser(null);setAuthenticated(false)}; if(authenticated===null)return <main className="loading">Đang tải...</main>; if(!authenticated||!user)return <BrowserRouter><Auth onAuthenticated={(u)=>{setUser(u);setAuthenticated(true)}}/></BrowserRouter>; return <BrowserRouter><Routes><Route path="/" element={<Library user={user} onLogout={logout}/>}/><Route path="/read/:id" element={<Reader/>}/><Route path="/admin" element={user.role==='admin'?<Admin user={user} onLogout={logout}/>:<Navigate to="/"/>}/></Routes></BrowserRouter> }
export default App
