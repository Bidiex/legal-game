import QRCode from 'qrcode'
import { supabase } from './supabase.js'
import { fetchState, subscribe, renderResults, winners, rpcError, escapeHtml, avatarHtml, syncClock, phaseOf, runCountdown, paintTimer } from './game.js'
import { play, haptic, confetti, toast, animateNumber, pulseClass, mountSoundToggle, reduced } from './fx.js'

const $ = id => document.getElementById(id)
const PIN_KEY = 'lg_host_pin'
const PIN_LEN = 6
let pin = sessionStorage.getItem(PIN_KEY)
let state = null
let lastStatus = null
let lastRoundId = null
let lastVotes = 0
let conn = 'connecting'
let ending = false
mountSoundToggle($('sound'))

const CARDS = ['panel', 'share', 'people-card', 'danger-card']
function show(on) {
  $('login').hidden = on
  $('logout').hidden = !on
  $('shortcuts').hidden = !on
  CARDS.forEach((id, i) => {
    const el = $(id)
    el.hidden = !on
    el.style.animationDelay = on && !reduced ? `${i * 70}ms` : ''
  })
  if (!on) resetPin()
}

// ── PIN de 6 casillas ──
const pinInput = $('pin')
const pinWrap = $('pin-wrap')
const boxes = [...pinWrap.querySelectorAll('.pin-box')]
let revealed = false
let checking = false

function paintPin() {
  const v = pinInput.value
  const focused = document.activeElement === pinInput
  boxes.forEach((b, i) => {
    const filled = i < v.length
    b.classList.toggle('is-filled', filled)
    b.classList.toggle('is-active', focused && !checking && i === Math.min(v.length, PIN_LEN - 1) && v.length < PIN_LEN)
    b.textContent = filled && revealed ? v[i] : ''
  })
}

function resetPin() {
  pinInput.value = ''
  checking = false
  pinWrap.classList.remove('is-error', 'is-ok', 'is-checking')
  $('lock').textContent = '🔒'
  $('login-fb').textContent = 'Se verifica solo al completar los 6 dígitos'
  $('login-fb').className = 'pin-msg'
  paintPin()
}

pinInput.addEventListener('input', () => {
  if (checking) return
  const clean = pinInput.value.replace(/\D/g, '').slice(0, PIN_LEN)
  const grew = clean.length > (pinInput._prev?.length ?? 0)
  pinInput.value = clean
  pinInput._prev = clean
  pinWrap.classList.remove('is-error')
  if (grew) {
    play('key')
    haptic(6)
    pulseClass(boxes[clean.length - 1], 'is-pop')
  }
  paintPin()
  if (clean.length === PIN_LEN) verifyPin(clean)
})
pinInput.addEventListener('focus', paintPin)
pinInput.addEventListener('blur', paintPin)
pinInput.addEventListener('keydown', e => { if (checking) e.preventDefault() })

$('pin-eye').addEventListener('click', () => {
  revealed = !revealed
  $('pin-eye').setAttribute('aria-pressed', revealed)
  $('pin-eye').textContent = revealed ? '🙈 Ocultar' : '👁️ Mostrar'
  paintPin()
  pinInput.focus()
})

$('login-form').addEventListener('submit', e => {
  e.preventDefault()
  if (pinInput.value.length === PIN_LEN) verifyPin(pinInput.value)
})

async function verifyPin(value) {
  checking = true
  pinWrap.classList.add('is-checking')
  $('login-fb').textContent = 'Verificando…'
  paintPin()
  const { data, error } = await supabase.rpc('lg_admin_verify', { p_pin: value })
  pinWrap.classList.remove('is-checking')
  if (error || !data) {
    play('error')
    haptic([50, 50, 50])
    pinWrap.classList.add('is-error')
    pulseClass(pinWrap, 'is-shake')
    $('login-fb').textContent = error ? 'No hay conexión. Intenta de nuevo.' : 'PIN incorrecto. Intenta de nuevo.'
    $('login-fb').className = 'pin-msg is-error'
    setTimeout(() => {
      pinInput.value = ''
      pinInput._prev = ''
      checking = false
      paintPin()
      pinInput.focus()
    }, 650)
    return
  }
  pinWrap.classList.add('is-ok')
  $('lock').textContent = '🔓'
  pulseClass($('lock'), 'is-pop')
  $('login-fb').textContent = '¡Bienvenido(a)!'
  $('login-fb').className = 'pin-msg is-ok'
  play('ok')
  haptic([20, 30, 20])
  pin = value
  sessionStorage.setItem(PIN_KEY, pin)
  setTimeout(() => {
    $('login').classList.add('is-leaving')
    setTimeout(() => { $('login').classList.remove('is-leaving'); start() }, reduced ? 0 : 280)
  }, reduced ? 0 : 650)
}

// ── Llamadas de host ──
async function call(fn, args = {}) {
  const { data, error } = await supabase.rpc(fn, { p_pin: pin, ...args })
  if (error) {
    play('error')
    toast(rpcError(error), 'error')
    if (error.message?.includes('pin_invalido')) logout()
    throw error
  }
  return data
}

function logout() {
  sessionStorage.removeItem(PIN_KEY)
  pin = null
  state = null
  $('live').classList.remove('is-open', 'is-closed', 'is-offline')
  $('live-text').textContent = '—'
  closeProjector()
  show(false)
  pinInput.focus()
}

// Salir = terminar el juego: los invitados pierden el acceso.
$('logout').addEventListener('click', () => $('end-dialog').showModal())
$('end-dialog').addEventListener('close', async () => {
  if ($('end-dialog').returnValue !== 'ok') return
  ending = true
  const { error } = await supabase.rpc('lg_admin_set_active', { p_pin: pin, p_active: false })
  ending = false
  if (error && !error.message?.includes('pin_invalido')) {
    play('error')
    toast('No se pudo terminar el juego. Revisa tu conexión.', 'error')
    return
  }
  play('bye')
  toast('Juego terminado. Los invitados ya no tienen acceso 👋', 'success')
  logout()
})

// Abrir el juego para los invitados (al entrar con el PIN).
async function activateGame() {
  const { error } = await supabase.rpc('lg_admin_set_active', { p_pin: pin, p_active: true })
  if (error) {
    if (error.message?.includes('pin_invalido')) { toast('Tu PIN ya no es válido', 'error'); logout() }
    else toast('No se pudo abrir el juego. Revisa tu conexión.', 'error')
  }
}

// ── Pintado ──
function setLive() {
  const round = state?.round
  const open = round?.status === 'open'
  $('live').classList.toggle('is-open', conn !== 'offline' && open)
  $('live').classList.toggle('is-closed', conn !== 'offline' && round?.status === 'closed')
  $('live').classList.toggle('is-offline', conn === 'offline')
  $('live-text').textContent = conn === 'offline' ? 'Sin conexión' : !round ? 'Sin rondas' : open ? 'En vivo' : 'Cerrada'
}

function winnerHtml(top, total) {
  if (!top.length) return '😅 Nadie votó en esta ronda'
  const names = top.map(w => `<b>${escapeHtml(w.name)}</b>`).join(' y ')
  const label = top.length > 1 ? 'Empate' : 'Ganador(a)'
  return `<span class="wb-trophy">🏆</span><span><small>${label}</small>${names}<small>${top[0].count} de ${total} ${total === 1 ? 'voto' : 'votos'} · ${top[0].pct}%</small></span>`
}

function render() {
  const { round, people, votes, settings } = state
  if (!settings.game_active) {
    if (ending) return
    toast('El juego se terminó desde otro dispositivo', 'info')
    logout()
    return
  }
  const phase = phaseOf(round)
  const open = phase === 'open'
  const closed = phase === 'closed'
  const timed = open && !!round.ends_at
  setLive()

  // Transiciones: votos nuevos, ronda cerrada.
  if (round && round.id === lastRoundId && votes.length > lastVotes) { play('tap'); pulseClass($('s-votes').parentElement, 'is-bump') }
  if (round && round.id === lastRoundId && lastStatus === 'open' && closed) {
    if (round.ends_at && round.status === 'open') play('buzz')
    if (votes.length) { play('win'); confetti({ count: 160, y: 0.3 }) }
  }
  lastRoundId = round?.id ?? null
  lastStatus = phase
  lastVotes = votes.length

  // Tiempo por ronda
  document.querySelectorAll('#timer-chips .chip').forEach(c => {
    const on = Number(c.dataset.s) === settings.round_seconds
    c.classList.toggle('is-on', on)
    c.setAttribute('aria-checked', on)
  })
  $('btn-extend').hidden = !timed
  paintTimer($('hero-timer'), round)

  const top = round ? winners(people, votes) : []
  const hero = $('hero')
  hero.classList.toggle('is-open', open)
  hero.classList.toggle('is-closed', closed)
  $('hero-kicker').textContent = !round ? 'Sin rondas' : `Ronda ${round.number} · ${open ? 'En vivo' : 'Cerrada'}`
  $('hero-title').textContent = !round ? '¿Listos?' : open ? 'Votando…' : top.length === 1 ? top[0].name : top.length ? 'Empate' : 'Sin votos'
  $('hero-sub').textContent = !round ? 'Lee la primera pregunta y empieza la ronda 1.'
    : timed ? 'La ronda se cierra sola cuando se acabe el tiempo.'
    : open ? 'Los votos llegan en tiempo real. Cierra cuando todos hayan votado.'
    : 'Lee la siguiente pregunta y abre una nueva ronda.'

  $('s-round').textContent = round ? round.number : '—'
  animateNumber($('s-people'), people.length)
  $('btn-new').innerHTML = `${round ? `▶ Ronda ${round.number + 1}` : '▶ Empezar ronda 1'} <kbd>N</kbd>`
  $('btn-new').classList.toggle('is-attention', !round || closed)
  $('btn-toggle').disabled = !round
  $('btn-toggle').innerHTML = `${open ? '⏹ Cerrar votación' : '↺ Reabrir votación'} <kbd>C</kbd>`

  $('no-round').hidden = !!round
  $('results').hidden = !round
  const total = round ? renderResults($('results'), people, votes) : 0
  if (!round) $('results').innerHTML = ''
  animateNumber($('s-votes'), total)

  $('winner').hidden = !closed
  if (closed) $('winner').innerHTML = winnerHtml(top, total)

  renderPeople(people)

  renderProjector(top, total)
}

function renderProjector(top, total) {
  if ($('projector').hidden) return
  const { round, people, votes } = state
  const closed = phaseOf(round) === 'closed'
  $('proj-kicker').textContent = !round ? 'Legal Game' : `Ronda ${round.number} · ${closed ? 'Cerrada' : 'En vivo'}`
  $('proj-title').textContent = !round ? '¡Escanea y prepárate!' : closed ? 'Resultados' : '¿Quién es?'
  animateNumber($('proj-votes'), total)
  $('proj-votes-label').textContent = total === 1 ? 'voto' : 'votos'
  $('proj-winner').hidden = !closed
  if (closed) $('proj-winner').innerHTML = winnerHtml(top, total)
  if (round) renderResults($('proj-results'), people, votes)
  else $('proj-results').innerHTML = ''
}

async function refresh() {
  if (!pin) return
  try {
    const next = await fetchState()
    if (!pin) return
    state = next
    if (conn === 'offline') conn = 'live'
    render()
  } catch (e) {
    console.error(e)
    conn = 'offline'
    setLive()
  }
}

async function withBusy(btn, fn) {
  btn.disabled = true
  btn.classList.add('is-busy')
  try { await fn() } catch { /* ya mostrado */ } finally {
    btn.disabled = false
    btn.classList.remove('is-busy')
    await refresh()
  }
}

// ── Acciones ──
function newRound() {
  withBusy($('btn-new'), async () => {
    const r = await call('lg_admin_new_round')
    play('round')
    toast(`Ronda ${r?.number ?? ''} abierta 🎙️`, 'success')
  })
}
function toggleRound() {
  if (!state?.round) return
  const open = phaseOf(state.round) === 'open'
  withBusy($('btn-toggle'), async () => {
    await call(open ? 'lg_admin_close_round' : 'lg_admin_reopen_round')
    if (!open) toast('Votación reabierta', 'info')
  })
}

$('btn-new').addEventListener('click', newRound)
$('btn-toggle').addEventListener('click', toggleRound)

$('btn-reset').addEventListener('click', () => $('reset-dialog').showModal())
$('reset-dialog').addEventListener('close', () => {
  if ($('reset-dialog').returnValue !== 'ok') return
  withBusy($('btn-reset'), async () => {
    await call('lg_admin_reset')
    toast('Juego reiniciado 🧹', 'success')
  })
})

// ── Participantes: el host los crea uno a uno con nombre y foto ──
let peopleKey = ''
function renderPeople(people) {
  const n = people.length
  $('people-count').textContent = `${n} ${n === 1 ? 'participante' : 'participantes'}`
  $('no-people').hidden = n > 0
  const key = people.map(p => `${p.id}:${p.name}:${p.photo_v}:${!!p.photo}`).join('|')
  if (key === peopleKey) return
  peopleKey = key
  $('people-list').innerHTML = people.map((p, i) => `
    <li class="people-item" data-id="${p.id}" style="animation-delay:${reduced ? 0 : i * 30}ms">
      ${avatarHtml(p)}
      <span class="people-item-name">${escapeHtml(p.name)}${p.photo_v ? '' : '<small>Sin foto</small>'}</span>
      <span class="people-item-actions">
        <button class="icon-btn" type="button" data-act="up" aria-label="Subir" ${i === 0 ? 'disabled' : ''}>↑</button>
        <button class="icon-btn" type="button" data-act="down" aria-label="Bajar" ${i === n - 1 ? 'disabled' : ''}>↓</button>
        <button class="icon-btn" type="button" data-act="edit" aria-label="Editar">✎</button>
      </span>
    </li>`).join('')
}

$('people-list').addEventListener('click', async e => {
  const btn = e.target.closest('button[data-act]')
  if (!btn) return
  const id = Number(btn.closest('.people-item').dataset.id)
  const person = state?.people.find(p => p.id === id)
  if (!person) return
  if (btn.dataset.act === 'edit') return openPerson(person)
  btn.disabled = true
  try {
    await call('lg_admin_move_person', { p_id: id, p_dir: btn.dataset.act === 'up' ? -1 : 1 })
    play('tap')
  } catch { /* ya mostrado */ }
  await refresh()
})

// Recorta la foto al centro (cuadrada) y la reduce a 256 px en JPEG: pesa ~20 KB.
const PHOTO_PX = 256
async function processPhoto(file) {
  if (!file.type.startsWith('image/')) throw new Error('no_imagen')
  let src
  try { src = await createImageBitmap(file, { imageOrientation: 'from-image' }) }
  catch {
    src = await new Promise((ok, ko) => {
      const img = new Image()
      img.onload = () => ok(img)
      img.onerror = () => ko(new Error('no_imagen'))
      img.src = URL.createObjectURL(file)
    })
  }
  const w = src.width, h = src.height, side = Math.min(w, h)
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = PHOTO_PX
  const ctx = canvas.getContext('2d')
  ctx.imageSmoothingQuality = 'high'
  // Un poco más arriba del centro: en retratos la cara suele estar en el tercio superior.
  const sy = h > w ? Math.round((h - side) * 0.3) : Math.round((h - side) / 2)
  ctx.drawImage(src, Math.round((w - side) / 2), sy, side, side, 0, 0, PHOTO_PX, PHOTO_PX)
  src.close?.()
  return canvas.toDataURL('image/jpeg', 0.82)
}

let editing = null      // participante que se edita (null = nuevo)
let draftPhoto = null   // data URL nueva elegida en el diálogo
let clearPhoto = false

function paintPreview(url) {
  $('photo-preview').innerHTML = url
    ? `<img src="${escapeHtml(url)}" alt="Foto del participante">`
    : '<span class="photo-empty">📷<small>Elegir foto</small></span>'
  $('photo-clear').hidden = !url
}

function openPerson(person = null) {
  editing = person
  draftPhoto = null
  clearPhoto = false
  $('person-title').textContent = person ? 'Editar participante' : 'Nuevo participante'
  $('person-save').textContent = person ? 'Guardar' : 'Crear'
  $('person-remove').hidden = !person
  $('person-name').value = person?.name ?? ''
  $('person-photo').value = ''
  $('person-msg').textContent = person ? '' : 'Toca el círculo para tomar o elegir una foto'
  $('person-msg').className = 'pin-msg'
  paintPreview(person?.photo ?? null)
  $('person-dialog').showModal()
  if (!person) setTimeout(() => $('person-name').focus(), 50)
}

$('btn-add-person').addEventListener('click', () => openPerson())
$('person-cancel').addEventListener('click', () => $('person-dialog').close())

$('person-photo').addEventListener('change', async e => {
  const file = e.target.files?.[0]
  if (!file) return
  $('photo-pick').classList.add('is-loading')
  try {
    draftPhoto = await processPhoto(file)
    clearPhoto = false
    paintPreview(draftPhoto)
    pulseClass($('photo-preview'), 'is-pop')
    $('person-msg').textContent = ''
    play('tap')
  } catch {
    play('error')
    $('person-msg').textContent = 'No se pudo leer esa imagen. Prueba con otra.'
    $('person-msg').className = 'pin-msg is-error'
  } finally {
    $('photo-pick').classList.remove('is-loading')
  }
})

$('photo-clear').addEventListener('click', () => {
  draftPhoto = null
  clearPhoto = !!editing?.photo
  $('person-photo').value = ''
  paintPreview(null)
})

$('person-form').addEventListener('submit', async e => {
  e.preventDefault()
  const name = $('person-name').value.trim().replace(/\s+/g, ' ')
  if (!name) { pulseClass($('person-name'), 'is-shake'); $('person-name').focus(); return }
  const save = $('person-save')
  save.disabled = true
  save.classList.add('is-busy')
  try {
    if (editing) {
      await call('lg_admin_update_person', { p_id: editing.id, p_name: name, p_photo: draftPhoto, p_clear_photo: clearPhoto })
      toast(`${name} actualizado(a) ✓`, 'success')
    } else {
      await call('lg_admin_add_person', { p_name: name, p_photo: draftPhoto })
      toast(`${name} ya está en el juego 🎉`, 'success')
    }
    play('ok')
    $('person-dialog').close()
  } catch { /* ya mostrado */ } finally {
    save.disabled = false
    save.classList.remove('is-busy')
  }
  await refresh()
})

$('person-remove').addEventListener('click', async () => {
  if (!editing) return
  const btn = $('person-remove')
  if (btn.dataset.confirm !== '1') {
    btn.dataset.confirm = '1'
    btn.textContent = `¿Seguro? Toca otra vez para quitar a ${editing.name.split(' ')[0]}`
    setTimeout(() => { btn.dataset.confirm = ''; btn.textContent = 'Quitar del juego' }, 3000)
    return
  }
  btn.dataset.confirm = ''
  btn.textContent = 'Quitar del juego'
  try {
    await call('lg_admin_remove_person', { p_id: editing.id })
    toast(`${editing.name} salió del juego`, 'info')
    $('person-dialog').close()
  } catch { /* ya mostrado */ }
  await refresh()
})

// ── Compartir: enlace + QR ──
const playerUrl = location.origin + '/'
$('share-url').value = playerUrl
$('proj-url').textContent = location.host
const qrOpts = { margin: 1, color: { dark: '#24324A', light: '#FFFFFF' } }
QRCode.toCanvas($('qr'), playerUrl, { ...qrOpts, width: 180 }).catch(console.error)
QRCode.toCanvas($('proj-qr'), playerUrl, { ...qrOpts, width: 240 }).catch(console.error)

$('btn-copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(playerUrl)
    $('btn-copy').textContent = '¡Copiado! ✓'
    play('ok')
  } catch { $('share-url').select() }
  setTimeout(() => $('btn-copy').textContent = 'Copiar', 1500)
})

// ── Proyector ──
function openProjector() {
  $('projector').hidden = false
  document.body.classList.add('no-scroll')
  $('proj-results').innerHTML = ''
  document.documentElement.requestFullscreen?.().catch(() => {})
  if (state) render()
}
function closeProjector() {
  if ($('projector').hidden) return
  $('projector').hidden = true
  document.body.classList.remove('no-scroll')
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
}
$('btn-projector').addEventListener('click', openProjector)
$('proj-close').addEventListener('click', closeProjector)
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) closeProjector() })

// ── Atajos de teclado ──
document.addEventListener('keydown', e => {
  if (!pin || e.metaKey || e.ctrlKey || e.altKey) return
  if (e.target.closest('input, textarea') || document.querySelector('dialog[open]')) return
  const k = e.key.toLowerCase()
  if (k === 'n') { e.preventDefault(); newRound() }
  else if (k === 'c') { e.preventDefault(); toggleRound() }
  else if (k === 'p') { e.preventDefault(); $('projector').hidden ? openProjector() : closeProjector() }
  else if (k === 'escape') closeProjector()
})

// ── Tiempo por ronda ──
document.querySelectorAll('#timer-chips .chip').forEach(chip => chip.addEventListener('click', async () => {
  const s = Number(chip.dataset.s)
  if (state?.settings.round_seconds === s) return
  play('tap')
  try {
    await call('lg_admin_set_timer', { p_seconds: s })
    if (state) state.settings.round_seconds = s
    toast(s ? `Las próximas rondas durarán ${s} s ⏱️` : 'Rondas sin límite de tiempo', 'success')
  } catch { /* ya mostrado */ }
  refresh()
}))

$('btn-extend').addEventListener('click', e => withBusy(e.currentTarget, async () => {
  await call('lg_admin_extend_round', { p_seconds: 15 })
  play('ok')
  toast('+15 segundos ⏱️', 'success')
}))

// Cuenta regresiva del host (y del proyector)
let lastSecs = null
runCountdown(() => state?.round, round => {
  if (!state || !pin) return
  const secs = paintTimer($('hero-timer'), round)
  paintTimer($('proj-timer'), round)
  if (secs !== null && secs !== lastSecs && secs <= 5 && secs > 0) play('tick')
  lastSecs = secs
  if (phaseOf(round) !== lastStatus) render()
})

let started = false
async function start() {
  show(true)
  await activateGame()
  if (!pin) return
  refresh()
  if (!started) {
    started = true
    subscribe(refresh, s => { conn = s; if (state) setLive() })
  }
}

syncClock()

if (pin) start()
else { show(false); pinInput.focus() }
