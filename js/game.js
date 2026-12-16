// Estado compartido del juego + suscripción en tiempo real.
import { supabase } from './supabase.js'

export async function fetchState() {
  const [{ data: people, error: e1 }, { data: rounds, error: e2 }] = await Promise.all([
    supabase.from('lg_people').select('id,name,sort').eq('active', true).order('sort'),
    supabase.from('lg_rounds').select('*').order('id', { ascending: false }).limit(1),
  ])
  if (e1 || e2) throw e1 || e2
  const round = rounds?.[0] ?? null
  let votes = []
  if (round) {
    const { data, error } = await supabase
      .from('lg_votes').select('person_id,device_id').eq('round_id', round.id)
    if (error) throw error
    votes = data
  }
  return { people, round, votes }
}

// Llama a onChange cada vez que algo cambie (con un pequeño debounce).
export function subscribe(onChange) {
  let t
  const fire = () => { clearTimeout(t); t = setTimeout(onChange, 150) }
  const channel = supabase.channel('legal-game')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'lg_rounds' }, fire)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'lg_votes' }, fire)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'lg_people' }, fire)
    .subscribe()
  // Respaldo por si el socket se cae (móviles en segundo plano).
  const poll = setInterval(fire, 8000)
  document.addEventListener('visibilitychange', () => { if (!document.hidden) fire() })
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

const PALETTE = ['#22C55E', '#B7D9E8', '#F59E0B', '#7C3AED', '#EF4444', '#3B82F6', '#EC4899', '#14B8A6']
export function colorFor(id) { return PALETTE[Number(id) % PALETTE.length] }

export function initials(name) {
  return name.trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase()
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
}

export function renderResults(container, people, votes, { highlightId } = {}) {
  const rows = tally(people, votes)
  const total = rows[0]?.total ?? 0
  container.innerHTML = rows.map(r => `
    <div class="result-row ${r.leader ? 'is-leader' : ''} ${r.id === highlightId ? 'is-mine' : ''}">
      <div class="result-head">
        <span class="result-name">${r.leader ? '👑 ' : ''}${escapeHtml(r.name)}${r.id === highlightId ? ' <span class="badge badge-common">tu voto</span>' : ''}</span>
        <span class="result-count">${r.count} <small>(${r.pct}%)</small></span>
      </div>
      <div class="result-bar"><div class="result-fill" style="width:${r.pct}%;background:${colorFor(r.id)}"></div></div>
    </div>`).join('')
  return total
}

export function rpcError(err) {
  const m = err?.message || ''
  if (m.includes('ya_votaste')) return 'Ya votaste en esta ronda.'
  if (m.includes('ronda_cerrada')) return 'La votación de esta ronda ya se cerró.'
  if (m.includes('persona_invalida')) return 'Esa persona ya no está en la lista.'
  if (m.includes('pin_invalido')) return 'PIN incorrecto.'
  return 'Algo salió mal. Intenta de nuevo.'
}
