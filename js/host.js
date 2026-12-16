import { supabase } from './supabase.js'
import { fetchState, subscribe, renderResults, rpcError } from './game.js'

const $ = id => document.getElementById(id)
const PIN_KEY = 'lg_host_pin'
let pin = sessionStorage.getItem(PIN_KEY)
let state = null
let peopleDirty = false

function show(on) {
  $('login').hidden = on
  ;['panel', 'share', 'people-card'].forEach(id => $(id).hidden = !on)
}

function flash(el, msg, kind = 'error') {
  el.className = `feedback feedback-${kind} visible`
  el.textContent = msg
  clearTimeout(el._t)
  el._t = setTimeout(() => el.classList.remove('visible'), 3500)
}

async function call(fn, args = {}) {
  const { data, error } = await supabase.rpc(fn, { p_pin: pin, ...args })
  if (error) {
    flash($('panel-fb'), rpcError(error))
    if (error.message?.includes('pin_invalido')) logout()
    throw error
  }
  return data
}

function logout() {
  sessionStorage.removeItem(PIN_KEY)
  pin = null
  show(false)
}

function render() {
  const { round, people, votes } = state
  const open = round?.status === 'open'
  $('live').classList.toggle('is-open', open)
  $('live').classList.toggle('is-closed', round?.status === 'closed')
  $('live-text').textContent = !round ? 'Sin rondas' : open ? 'Votando' : 'Cerrada'

  $('s-round').textContent = round ? round.number : '—'
  $('s-people').textContent = people.length
  $('btn-new').textContent = round ? `▶ Ronda ${round.number + 1}` : '▶ Empezar ronda 1'
  $('btn-toggle').disabled = !round
  $('btn-toggle').textContent = open ? 'Cerrar votación' : 'Reabrir votación'

  $('no-round').hidden = !!round
  $('results').hidden = !round
  const total = round ? renderResults($('results'), people, votes) : 0
  $('s-votes').textContent = total

  if (!peopleDirty) $('people').value = people.map(p => p.name).join('\n')
}

async function refresh() {
  try {
    state = await fetchState()
    render()
  } catch (e) {
    console.error(e)
    $('live-text').textContent = 'Sin conexión'
  }
}

async function withBusy(btn, fn) {
  btn.disabled = true
  try { await fn() } catch { /* ya mostrado */ } finally { btn.disabled = false; await refresh() }
}

// ── Login ──
$('login-form').addEventListener('submit', async e => {
  e.preventDefault()
  const value = $('pin').value.trim()
  const { data, error } = await supabase.rpc('lg_admin_verify', { p_pin: value })
  if (error || !data) return flash($('login-fb'), 'PIN incorrecto.')
  pin = value
  sessionStorage.setItem(PIN_KEY, pin)
  start()
})

// ── Acciones ──
$('btn-new').addEventListener('click', e => withBusy(e.currentTarget, () => call('lg_admin_new_round')))
$('btn-toggle').addEventListener('click', e => withBusy(e.currentTarget, () =>
  call(state.round?.status === 'open' ? 'lg_admin_close_round' : 'lg_admin_reopen_round')))
$('btn-reset').addEventListener('click', e => {
  if (!confirm('¿Borrar todas las rondas y votos? La lista de personas se mantiene.')) return
  withBusy(e.currentTarget, () => call('lg_admin_reset'))
})

$('people').addEventListener('input', () => { peopleDirty = true })
$('btn-people').addEventListener('click', e => withBusy(e.currentTarget, async () => {
  const names = [...new Set($('people').value.split('\n').map(s => s.trim()).filter(Boolean))]
  await call('lg_admin_set_people', { p_names: names })
  peopleDirty = false
  flash($('people-fb'), `Lista guardada (${names.length} personas).`, 'success')
}))

$('share-url').value = location.origin + '/'
$('btn-copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('share-url').value); $('btn-copy').textContent = '¡Copiado!' }
  catch { $('share-url').select() }
  setTimeout(() => $('btn-copy').textContent = 'Copiar', 1500)
})

let started = false
function start() {
  show(true)
  refresh()
  if (!started) { started = true; subscribe(refresh) }
}

if (pin) start()
else show(false)
