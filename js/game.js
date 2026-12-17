// Estado compartido del juego + suscripción en tiempo real.
import { supabase } from './supabase.js'
import { animateNumber, pulseClass, reduced } from './fx.js'

export async function fetchState() {
  const [{ data: people, error: e1 }, { data: rounds, error: e2 }, { data: cfg, error: e3 }] = await Promise.all([
    supabase.from('lg_people').select('id,name,sort,photo_v').eq('active', true).order('sort').order('id'),
    supabase.from('lg_rounds').select('*').order('id', { ascending: false }).limit(1),
    supabase.from('lg_settings').select('round_seconds,game_active').eq('id', 1).maybeSingle(),
  ])
  if (e1 || e2 || e3) throw e1 || e2 || e3
  await attachPhotos(people)
  const settings = { round_seconds: cfg?.round_seconds ?? 0, game_active: !!cfg?.game_active }
  const round = settings.game_active ? (rounds?.[0] ?? null) : null
  let votes = []
  if (round) {
    const { data, error } = await supabase
      .from('lg_votes').select('person_id,device_id').eq('round_id', round.id)
    if (error) throw error
    votes = data
  }
  return { people, round, votes, settings }
}

// Las fotos pesan: se descargan solo cuando cambian (photo_v) y quedan en caché.
const photoCache = new Map() // id -> { v, photo }
async function attachPhotos(people) {
  const stale = people.filter(p => p.photo_v > 0 && photoCache.get(p.id)?.v !== p.photo_v)
  if (stale.length) {
    const { data, error } = await supabase.from('lg_people').select('id,photo,photo_v').in('id', stale.map(p => p.id))
    if (error) throw error
    for (const r of data) photoCache.set(r.id, { v: r.photo_v, photo: r.photo })
  }
  for (const p of people) {
    const c = photoCache.get(p.id)
    p.photo = p.photo_v > 0 && c?.v === p.photo_v ? c.photo : null
  }
}

// ── Reloj sincronizado con el servidor ──
let clockOffset = 0
export async function syncClock() {
  try {
    const t0 = Date.now()
    const { data } = await supabase.rpc('lg_server_now')
    const t1 = Date.now()
    if (data) clockOffset = new Date(data).getTime() - (t0 + t1) / 2
  } catch { /* se usa la hora local */ }
}
export const serverNow = () => Date.now() + clockOffset

// Milisegundos que le quedan a la ronda; null si no tiene tiempo límite.
// Durante la intro (antes de starts_at) se queda fijo en la duración completa.
export function remainingMs(round) {
  if (!round?.ends_at || round.status !== 'open') return null
  const ms = new Date(round.ends_at).getTime() - serverNow()
  return round.duration_s ? Math.min(ms, round.duration_s * 1000) : ms
}

// Milisegundos que faltan para que arranque la cuenta regresiva (0 si ya arrancó).
export function introMs(round) {
  if (!round?.starts_at || round.status !== 'open') return 0
  return Math.max(0, new Date(round.starts_at).getTime() - serverNow())
}

// Fase efectiva: 'none' | 'open' | 'closed'. Una ronda con el tiempo vencido
// cuenta como cerrada aunque el servidor todavía no la haya marcado.
export function phaseOf(round) {
  if (!round) return 'none'
  if (round.status !== 'open') return 'closed'
  const ms = remainingMs(round)
  return ms === null || ms > 0 ? 'open' : 'closed'
}

// Bucle de cuenta regresiva: llama a onTick ~5 veces por segundo y, al vencer
// el tiempo, pide al servidor cerrar la ronda (solo la cierra si de verdad venció).
export function runCountdown(getRound, onTick) {
  let lastTry = 0
  setInterval(() => {
    const round = getRound()
    const ms = remainingMs(round)
    onTick(round, ms)
    if (ms !== null && ms <= -1000 && Date.now() - lastTry > 1500) {
      lastTry = Date.now()
      supabase.rpc('lg_close_if_expired').then(() => {}, () => {})
    }
  }, 200)
}

// Anillo de cuenta regresiva.
export function timerRing(cls = '') {
  return `<div class="timer ${cls}" hidden aria-live="off">
    <svg viewBox="0 0 44 44" aria-hidden="true"><circle class="timer-track" cx="22" cy="22" r="19"/><circle class="timer-bar" cx="22" cy="22" r="19" pathLength="100"/></svg>
    <span class="timer-num">0</span>
  </div>`
}

// Pinta un anillo; devuelve los segundos que quedan (o null si no hay límite).
export function paintTimer(el, round) {
  if (!el) return null
  const ms = remainingMs(round)
  if (ms === null) { el.hidden = true; return null }
  el.hidden = false
  const secs = Math.max(0, Math.ceil(ms / 1000))
  const total = Math.max(1, round.duration_s || secs) * 1000
  const frac = Math.max(0, Math.min(1, ms / total))
  el.querySelector('.timer-num').textContent = secs
  el.querySelector('.timer-bar').style.strokeDashoffset = String(100 - frac * 100)
  el.classList.toggle('is-warn', secs <= 10 && secs > 5)
  el.classList.toggle('is-danger', secs <= 5)
  el.classList.toggle('is-done', secs === 0)
  return secs
}

// Llama a onChange cada vez que algo cambie (con un pequeño debounce).
// onStatus recibe 'live' | 'connecting' | 'offline'.
export function subscribe(onChange, onStatus = () => {}) {
  let t
  const fire = () => { clearTimeout(t); t = setTimeout(onChange, 150) }
  onStatus('connecting')
  const channel = supabase.channel('legal-game')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'lg_rounds' }, fire)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'lg_votes' }, fire)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'lg_people' }, fire)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'lg_settings' }, fire)
    .subscribe(status => {
      if (status === 'SUBSCRIBED') { onStatus('live'); fire() }
      else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') onStatus('offline')
    })
  // Respaldo por si el socket se cae (móviles en segundo plano).
  const poll = setInterval(fire, 8000)
  document.addEventListener('visibilitychange', () => { if (!document.hidden) fire() })
  addEventListener('online', fire)
  return () => { clearInterval(poll); supabase.removeChannel(channel) }
}

export function tally(people, votes) {
  const counts = new Map(people.map(p => [p.id, 0]))
  for (const v of votes) if (counts.has(v.person_id)) counts.set(v.person_id, counts.get(v.person_id) + 1)
  const total = [...counts.values()].reduce((a, b) => a + b, 0)
  const max = Math.max(0, ...counts.values())
  return people
    .map(p => ({ ...p, count: counts.get(p.id), pct: total ? Math.round(counts.get(p.id) * 100 / total) : 0 }))
    .map(p => ({ ...p, leader: max > 0 && p.count === max }))
    .sort((a, b) => b.count - a.count || a.sort - b.sort)
    .map(p => ({ ...p, total }))
}

// Ganador(es) de la ronda: [] si no hay votos, varios si hay empate.
export function winners(people, votes) {
  return tally(people, votes).filter(r => r.leader)
}

const PALETTE = ['#22C55E', '#B7D9E8', '#F59E0B', '#7C3AED', '#EF4444', '#3B82F6', '#EC4899', '#14B8A6']
export function colorFor(id) { return PALETTE[Number(id) % PALETTE.length] }

export function initials(name) {
  return name.trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase()
}

// Avatar redondo: la foto si hay, si no las iniciales sobre un color.
export function avatarHtml(p, cls = '') {
  const inner = p.photo ? `<img src="${escapeHtml(p.photo)}" alt="" decoding="async">` : escapeHtml(initials(p.name))
  return `<span class="avatar ${cls}${p.photo ? ' has-photo' : ''}" style="background:${colorFor(p.id)}">${inner}</span>`
}
export function paintAvatar(el, p) {
  el.classList.toggle('has-photo', !!p.photo)
  if (p.photo) {
    let img = el.querySelector('img')
    if (!img) { el.textContent = ''; img = document.createElement('img'); img.alt = ''; img.decoding = 'async'; el.appendChild(img) }
    if (img.getAttribute('src') !== p.photo) img.src = p.photo
  } else if (el.querySelector('img') || el.textContent !== initials(p.name)) {
    el.textContent = initials(p.name)
  }
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
}

// Pinta o actualiza los resultados sin rehacer el DOM: las barras crecen,
// los números cuentan y las filas se reordenan con animación (FLIP).
export function renderResults(container, people, votes, { highlightId } = {}) {
  const rows = tally(people, votes)
  const total = rows[0]?.total ?? 0
  const before = new Map()
  const existing = new Map()
  for (const el of container.querySelectorAll(':scope > .result-row')) {
    before.set(el.dataset.id, el.getBoundingClientRect().top)
    existing.set(el.dataset.id, el)
  }
  const keep = new Set()
  rows.forEach((r, i) => {
    const id = String(r.id)
    keep.add(id)
    let el = existing.get(id)
    const isNew = !el
    if (isNew) {
      el = document.createElement('div')
      el.className = 'result-row'
      el.dataset.id = id
      el.style.setProperty('--i', i)
      el.innerHTML = `
        <div class="result-head">
          <span class="result-rank"></span>
          <span class="avatar avatar-sm"></span>
          <span class="result-name"><span class="crown" aria-hidden="true">👑</span><span class="nm"></span><span class="badge badge-common mine-badge">tú</span></span>
          <span class="result-count"><b class="n">0</b> <small class="pct"></small></span>
        </div>
        <div class="result-bar"><div class="result-fill" style="width:0%"></div></div>`
      el.querySelector('.avatar').style.background = colorFor(r.id)
      el.querySelector('.result-fill').style.background = colorFor(r.id)
    }
    paintAvatar(el.querySelector('.avatar'), r)
    el.querySelector('.nm').textContent = r.name
    el.querySelector('.result-rank').textContent = r.count ? `#${i + 1}` : '–'
    el.querySelector('.pct').textContent = `${r.pct}%`
    const n = el.querySelector('.n')
    const prev = Number(n.dataset.val ?? 0)
    animateNumber(n, r.count)
    if (!isNew && r.count > prev) pulseClass(el, 'is-bump')
    const wasLeader = el.classList.contains('is-leader')
    el.classList.toggle('is-leader', r.leader)
    if (r.leader && !wasLeader && !isNew) pulseClass(el.querySelector('.crown'), 'is-pop')
    el.classList.toggle('is-mine', r.id === highlightId)
    el.classList.toggle('is-zero', r.count === 0)
    const fill = el.querySelector('.result-fill')
    if (isNew) requestAnimationFrame(() => requestAnimationFrame(() => { fill.style.width = r.pct + '%' }))
    else fill.style.width = r.pct + '%'
    container.appendChild(el)
  })
  existing.forEach((el, id) => { if (!keep.has(id)) el.remove() })
  if (!reduced) {
    for (const el of container.querySelectorAll(':scope > .result-row')) {
      const old = before.get(el.dataset.id)
      if (old == null) continue
      const dy = old - el.getBoundingClientRect().top
      if (Math.abs(dy) > 1) el.animate(
        [{ transform: `translateY(${dy}px)` }, { transform: 'none' }],
        { duration: 500, easing: 'cubic-bezier(.2,.8,.2,1)' })
    }
  }
  return total
}

export function rpcError(err) {
  const m = err?.message || ''
  if (m.includes('ya_votaste')) return 'Ya votaste en esta ronda.'
  if (m.includes('ronda_cerrada')) return 'La votación de esta ronda ya se cerró.'
  if (m.includes('persona_invalida')) return 'Esa persona ya no está en la lista.'
  if (m.includes('pin_invalido')) return 'PIN incorrecto.'
  if (m.includes('juego_cerrado')) return 'El juego está cerrado.'
  if (m.includes('tiempo_invalido')) return 'Ese tiempo no es válido.'
  if (m.includes('nombre_repetido')) return 'Ya hay un participante con ese nombre.'
  if (m.includes('nombre_invalido')) return 'Escribe un nombre (máximo 60 caracteres).'
  if (m.includes('lg_people_photo_chk')) return 'Esa foto no se pudo guardar. Prueba con otra.'
  return 'Algo salió mal. Intenta de nuevo.'
}
