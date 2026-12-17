import { supabase } from './supabase.js'
import {
  fetchState, subscribe, renderResults, winners, avatarHtml, escapeHtml, rpcError,
  syncClock, phaseOf, runCountdown, timerRing, paintTimer, introMs,
} from './game.js'
import { play, haptic, confetti, confettiFrom, splash, toast, animateNumber, pulseClass, mountSoundToggle } from './fx.js'

const view = document.getElementById('view')
const live = document.getElementById('live')
const liveText = document.getElementById('live-text')
mountSoundToggle(document.getElementById('sound'))

const DEVICE_KEY = 'lg_device_id'
let deviceId = localStorage.getItem(DEVICE_KEY)
if (!deviceId) {
  deviceId = crypto.randomUUID()
  localStorage.setItem(DEVICE_KEY, deviceId)
}

let state = null
let selectedId = null
let lastRoundId = null
let lastPhase = null
let wasActive = null
let screen = null     // qué pantalla está pintada, para no re-renderizar mientras eligen
let sending = false
let conn = 'connecting'
let tipTimer = null
let busy = false      // mientras se muestra un splash no se repinta
let lastSecs = null
const celebrated = new Set()

const TIPS = [
  'Sube el volumen para escuchar bien la pregunta 🔊',
  'Cada ronda es nueva: piensa rápido ⚡',
  'Tu voto es anónimo 🤫',
  'Los resultados se mueven en vivo 📊',
  'No cierres esta pantalla, avisamos cuando empiece 📱',
]

function setLive() {
  const round = state?.round
  const active = state?.settings.game_active
  const ph = phaseOf(round)
  live.classList.toggle('is-open', conn !== 'offline' && active && ph === 'open')
  live.classList.toggle('is-closed', conn !== 'offline' && active && ph === 'closed')
  live.classList.toggle('is-offline', conn === 'offline' || (state && !active))
  liveText.textContent = conn === 'offline' ? 'Sin conexión'
    : state && !active ? 'Cerrado'
    : ph === 'none' ? 'En espera' : ph === 'open' ? 'En vivo' : 'Cerrada'
}

function header(emoji, kicker, title, sub) {
  return `
    <div class="round-header">
      ${emoji ? `<div class="big-emoji">${emoji}</div>` : ''}
      ${kicker ? `<div class="round-kicker">${kicker}</div>` : ''}
      <h1 class="round-title">${title}</h1>
      ${sub ? `<p class="round-sub">${sub}</p>` : ''}
    </div>`
}

function stopTips() { clearInterval(tipTimer); tipTimer = null }

// El host cerró la sesión: sin acceso a nada del juego.
function renderEnded() {
  if (screen === 'ended') return
  stopTips()
  screen = 'ended'
  lastRoundId = null
  lastPhase = null
  selectedId = null
  view.innerHTML = `
    ${header('🔒', 'Legal Game', 'Juego cerrado', 'El host terminó la sesión. Si la vuelve a abrir, esta pantalla se actualiza sola.')}
    <p class="next-hint"><span class="live-dot"></span> Esperando al host…</p>`
}

function renderWaiting() {
  if (screen === 'waiting') return
  screen = 'waiting'
  view.innerHTML = `
    <div class="round-header">
      <div class="eq" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>
      <div class="round-kicker">Legal Game</div>
      <h1 class="round-title">Esperando al host<span class="dots"><i>.</i><i>.</i><i>.</i></span></h1>
      <p class="round-sub">El juego empieza en cuanto se abra la primera ronda.</p>
    </div>
    <p class="tip" id="tip"></p>`
  let i = Math.floor(Math.random() * TIPS.length)
  const tip = view.querySelector('#tip')
  const next = () => {
    tip.classList.remove('is-in')
    setTimeout(() => { tip.textContent = TIPS[i++ % TIPS.length]; tip.classList.add('is-in') }, 250)
  }
  next()
  stopTips()
  tipTimer = setInterval(next, 4000)
}

function renderVoting() {
  const { round, people } = state
  const key = `vote:${round.id}:${round.ends_at ?? ''}:${people.map(p => p.id + p.name + p.photo_v).join(',')}`
  if (screen === key) { updateVoteCount(); return updateConfirm() }
  stopTips()
  screen = key
  view.innerHTML = `
    <div class="round-header">
      <div class="round-kicker">Ronda ${round.number}</div>
      ${timerRing('timer-xl')}
      <h1 class="round-title">¿Quién es?</h1>
      <p class="round-sub">Escucha la pregunta y toca a una persona.</p>
    </div>
    <div class="vote-meter"><span class="live-dot"></span><b id="vcount">0</b><span id="vlabel">votos</span><span>ya</span></div>
    <div class="people-grid">
      ${people.map((p, i) => `
        <button class="person-btn" data-id="${p.id}" style="--i:${i}" type="button">
          ${avatarHtml(p)}
          <span class="person-name">${escapeHtml(p.name)}</span>
          <span class="check" aria-hidden="true">✓</span>
        </button>`).join('')}
    </div>
    <div class="confirm-bar">
      <button id="confirm" class="btn btn-primary btn-lg w-full" disabled type="button">Elige a alguien</button>
    </div>`

  view.querySelectorAll('.person-btn').forEach(b => b.addEventListener('click', () => {
    const id = Number(b.dataset.id)
    if (sending) return
    selectedId = selectedId === id ? null : id
    play('tap')
    haptic(10)
    updateConfirm()
    if (selectedId) pulseClass(b, 'is-picked')
  }))
  view.querySelector('#confirm').addEventListener('click', sendVote)
  paintTimers()
  updateVoteCount()
  updateConfirm()
}

function updateVoteCount() {
  const el = view.querySelector('#vcount')
  if (!el) return
  const n = state.votes.length
  if (Number(el.dataset.val ?? 0) !== n) pulseClass(el.parentElement, 'is-bump')
  animateNumber(el, n)
  view.querySelector('#vlabel').textContent = n === 1 ? 'voto' : 'votos'
}

function updateConfirm() {
  const btn = view.querySelector('#confirm')
  if (!btn) return
  if (!state.people.some(p => p.id === selectedId)) selectedId = null
  view.querySelector('.people-grid').classList.toggle('has-selection', !!selectedId)
  view.querySelectorAll('.person-btn').forEach(b =>
    b.classList.toggle('is-selected', Number(b.dataset.id) === selectedId))
  const sel = state.people.find(p => p.id === selectedId)
  btn.disabled = !sel || sending
  btn.classList.toggle('is-ready', !!sel && !sending)
  btn.innerHTML = sending ? '<span class="spinner"></span> Enviando…'
    : sel ? `Votar por ${escapeHtml(sel.name.split(' ')[0])} →` : 'Elige a alguien'
}

async function sendVote() {
  if (!selectedId || sending) return
  const btn = view.querySelector('#confirm')
  sending = true
  updateConfirm()
  const { error } = await supabase.rpc('lg_vote', {
    p_round: state.round.id, p_person: selectedId, p_device: deviceId,
  })
  sending = false
  if (error) {
    play('error')
    haptic([40, 40, 40])
    pulseClass(btn, 'is-shake')
    toast(rpcError(error), 'error')
    updateConfirm()
  } else {
    play('vote')
    haptic([20, 40, 60])
    confettiFrom(btn, { count: 80, spread: 0.8 })
  }
  await refresh()
}

function closedHeader(myVote) {
  const { round, people, votes } = state
  const top = winners(people, votes)
  if (!top.length) return header('😅', `Ronda ${round.number}`, 'Nadie votó', 'Esperando la siguiente pregunta…')
  const names = top.map(w => escapeHtml(w.name))
  const title = top.length === 1 ? names[0] : names.join(' y ')
  const hit = myVote && top.some(w => w.id === myVote.person_id)
  const sub = !myVote ? 'No alcanzaste a votar esta vez.'
    : hit ? '¡Pensaste igual que la mayoría! 🎯' : 'La mayoría pensó distinto 🤔'
  return `
    <div class="round-header winner-header">
      <div class="round-kicker">Ronda ${round.number} · ${top.length === 1 ? 'Ganador(a)' : 'Empate'}</div>
      <div class="trophy">🏆</div>
      <div class="winner-avatars">
        ${top.map(w => avatarHtml(w, 'avatar-xl')).join('')}
      </div>
      <h1 class="round-title winner-name">${title}</h1>
      <p class="round-sub">${sub}</p>
    </div>`
}

function renderResultsScreen(myVote, open) {
  const { round, people, votes } = state
  const key = `results:${round.id}:${open ? 'open' : 'closed'}:${round.ends_at ?? ''}:${myVote?.person_id ?? ''}`
  if (screen !== key) {
    stopTips()
    screen = key
    view.innerHTML = `
      ${open ? `
        <div class="round-header">
          <svg class="check-anim" viewBox="0 0 52 52" aria-hidden="true"><circle cx="26" cy="26" r="24"/><path d="M14 27l8 8 16-17"/></svg>
          <div class="round-kicker">Ronda ${round.number}</div>
          <h1 class="round-title">¡Voto enviado!</h1>
          <p class="round-sub">Mira cómo se mueven los votos en vivo 👀</p>
          <div class="timer-chip" id="timer-chip" hidden>${timerRing('timer-sm')}<span>para cerrar</span></div>
        </div>` : closedHeader(myVote)}
      <div class="results" id="results"></div>
      <p class="vote-total"><b id="total">0</b> <span id="total-label">votos</span></p>
      ${open ? '' : '<p class="next-hint"><span class="live-dot"></span> Esperando la siguiente pregunta…</p>'}`
    if (!open && votes.length && !celebrated.has(round.id)) {
      celebrated.add(round.id)
      play('win')
      haptic([30, 60, 30, 60, 120])
      setTimeout(() => confetti({ count: 160, y: 0.3 }), 150)
      setTimeout(() => confetti({ count: 80, x: 0.2, y: 0.5 }), 500)
      setTimeout(() => confetti({ count: 80, x: 0.8, y: 0.5 }), 700)
    }
    paintTimers()
  }
  const total = renderResults(view.querySelector('#results'), people, votes, { highlightId: myVote?.person_id })
  animateNumber(view.querySelector('#total'), total)
  view.querySelector('#total-label').textContent = total === 1 ? 'voto' : 'votos'
}

// Pinta los anillos de la pantalla y suena el tic-tac de los últimos segundos.
function paintTimers() {
  const round = state?.round
  let secs = null
  view.querySelectorAll('.timer').forEach(el => { secs = paintTimer(el, round) })
  const chip = view.querySelector('#timer-chip')
  if (chip) chip.hidden = secs === null
  if (secs !== null && secs !== lastSecs && phaseOf(round) === 'open') {
    if (secs <= 5 && secs > 0) { play('tick'); haptic(15) }
    const ring = view.querySelector('.timer:not([hidden])')
    if (secs <= 5 && ring) pulseClass(ring, 'is-beat')
  }
  lastSecs = secs
}

async function render() {
  setLive()
  const active = state.settings.game_active
  if (wasActive === true && !active) { play('bye'); haptic([40, 60, 40]) }
  wasActive = active
  if (!active) return renderEnded()

  const { round, votes } = state
  const ph = phaseOf(round)
  if (round && round.id !== lastRoundId) {
    const isNewRound = lastRoundId !== null || (ph === 'open' && !votes.some(v => v.device_id === deviceId))
    lastRoundId = round.id
    lastPhase = ph
    selectedId = null
    if (isNewRound && ph === 'open') {
      busy = true
      play('round')
      haptic([60, 40, 60])
      const sub = round.duration_s ? `Tienes ${round.duration_s} segundos ⏱️` : 'Escucha la pregunta 🎙️'
      // La pantalla dura lo que falta de intro: al quitarse, el reloj arranca completo.
      await splash({ kicker: '¡Atención!', title: `Ronda ${round.number}`, sub, ms: round.starts_at ? Math.max(1200, introMs(round) - 350) : 1700 })
      busy = false
    }
  } else if (round && ph !== lastPhase) {
    const closing = lastPhase === 'open' && ph === 'closed'
    const timedOut = closing && round.ends_at && (round.status === 'open' || new Date(round.closed_at) >= new Date(round.ends_at))
    lastPhase = ph
    if (closing) {
      busy = true
      if (timedOut) play('buzz')
      haptic(80)
      await splash({ title: timedOut ? '⏱️ ¡Tiempo!' : '🛑 ¡Votación cerrada!', sub: 'Veamos qué dijo la mayoría…', ms: 1300 })
      busy = false
    }
  }
  if (!round) return renderWaiting()
  const myVote = state.votes.find(v => v.device_id === deviceId)
  const open = phaseOf(round) === 'open'
  if (open && !myVote) return renderVoting()
  renderResultsScreen(myVote, open)
}

async function refresh() {
  if (busy) return
  try {
    state = await fetchState()
    if (conn === 'offline') conn = 'live'
    await render()
  } catch (e) {
    console.error(e)
    conn = 'offline'
    setLive()
  }
}

// La cuenta regresiva corre aparte: al llegar a 0 la pantalla cambia sola,
// sin esperar a que el servidor marque la ronda como cerrada.
runCountdown(() => state?.round, round => {
  if (!state || busy) return
  paintTimers()
  if (round && state.settings.game_active && phaseOf(round) !== lastPhase) render()
})

syncClock().then(refresh)
subscribe(refresh, s => {
  conn = s
  if (state) setLive()
})
