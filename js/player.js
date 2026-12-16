import { supabase } from './supabase.js'
import { fetchState, subscribe, renderResults, colorFor, initials, escapeHtml, rpcError } from './game.js'

const view = document.getElementById('view')
const live = document.getElementById('live')
const liveText = document.getElementById('live-text')

const DEVICE_KEY = 'lg_device_id'
let deviceId = localStorage.getItem(DEVICE_KEY)
if (!deviceId) {
  deviceId = crypto.randomUUID()
  localStorage.setItem(DEVICE_KEY, deviceId)
}

let state = null
let selectedId = null
let lastRoundId = null
let screen = null   // qué pantalla está pintada, para no re-renderizar el grid mientras eligen
let sending = false

function setLive(round) {
  live.classList.toggle('is-open', round?.status === 'open')
  live.classList.toggle('is-closed', round?.status === 'closed')
  liveText.textContent = !round ? 'En espera' : round.status === 'open' ? 'Votando' : 'Cerrada'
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

function renderWaiting() {
  screen = 'waiting'
  view.innerHTML = header('🎙️', 'Legal Game', 'Esperando…', 'El juego empieza en cuanto el host abra la primera ronda. Deja esta pantalla abierta.')
}

function renderVoting() {
  const { round, people } = state
  const key = `vote:${round.id}:${people.map(p => p.id + p.name).join(',')}`
  if (screen === key) return updateConfirm()
  screen = key
  view.innerHTML = `
    ${header('', `Ronda ${round.number}`, '¿Quién es?', 'Escucha la pregunta y vota por una persona.')}
    <div class="people-grid">
      ${people.map(p => `
        <button class="person-btn" data-id="${p.id}">
          <span class="avatar" style="background:${colorFor(p.id)}">${escapeHtml(initials(p.name))}</span>
          <span class="person-name">${escapeHtml(p.name)}</span>
        </button>`).join('')}
    </div>
    <div id="fb" class="feedback feedback-error"></div>
    <button id="confirm" class="btn btn-primary btn-lg w-full" disabled>Elige a alguien</button>`

  view.querySelectorAll('.person-btn').forEach(b => b.addEventListener('click', () => {
    selectedId = Number(b.dataset.id)
    updateConfirm()
  }))
  view.querySelector('#confirm').addEventListener('click', sendVote)
  updateConfirm()
}

function updateConfirm() {
  const btn = view.querySelector('#confirm')
  if (!btn) return
  if (!state.people.some(p => p.id === selectedId)) selectedId = null
  view.querySelectorAll('.person-btn').forEach(b =>
    b.classList.toggle('is-selected', Number(b.dataset.id) === selectedId))
  const sel = state.people.find(p => p.id === selectedId)
  btn.disabled = !sel || sending
  btn.textContent = sending ? 'Enviando…' : sel ? `Votar por ${sel.name}` : 'Elige a alguien'
}

async function sendVote() {
  if (!selectedId || sending) return
  sending = true
  updateConfirm()
  const { error } = await supabase.rpc('lg_vote', {
    p_round: state.round.id, p_person: selectedId, p_device: deviceId,
  })
  sending = false
  if (error) {
    const fb = view.querySelector('#fb')
    if (fb) { fb.textContent = rpcError(error); fb.classList.add('visible') }
    updateConfirm()
  }
  await refresh()
}

function renderResultsScreen(myVote) {
  const { round, people, votes } = state
  const open = round.status === 'open'
  const mine = myVote ? people.find(p => p.id === myVote.person_id) : null
  screen = 'results'
  view.innerHTML = `
    ${header(open ? '✅' : '🏁', `Ronda ${round.number}`,
      open ? (mine ? '¡Voto enviado!' : 'Resultados') : 'Votación cerrada',
      open ? 'Resultados en vivo. Espera la siguiente pregunta.' : 'Esperando la siguiente pregunta…')}
    <div class="results" id="results"></div>
    <p class="vote-total" id="total"></p>`
  const total = renderResults(view.querySelector('#results'), people, votes, { highlightId: myVote?.person_id })
  view.querySelector('#total').textContent = `${total} ${total === 1 ? 'voto' : 'votos'}`
}

function render() {
  const { round, votes } = state
  setLive(round)
  if (round && round.id !== lastRoundId) {
    if (lastRoundId !== null && navigator.vibrate) navigator.vibrate(120)
    lastRoundId = round.id
    selectedId = null
  }
  if (!round) return renderWaiting()
  const myVote = votes.find(v => v.device_id === deviceId)
  if (round.status === 'open' && !myVote) return renderVoting()
  renderResultsScreen(myVote)
}

async function refresh() {
  try {
    state = await fetchState()
    render()
  } catch (e) {
    console.error(e)
    liveText.textContent = 'Sin conexión'
  }
}

refresh()
subscribe(refresh)
