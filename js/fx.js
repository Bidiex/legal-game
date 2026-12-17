// Efectos: confeti, sonidos, vibración, números animados, splash y toasts.
export const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches

export function haptic(pattern = 12) {
  try { navigator.vibrate?.(pattern) } catch { /* sin soporte */ }
}

// ── Sonido (Web Audio, sin archivos) ──
const MUTE_KEY = 'lg_muted'
let ctx = null
export const isMuted = () => localStorage.getItem(MUTE_KEY) === '1'
export const setMuted = v => localStorage.setItem(MUTE_KEY, v ? '1' : '0')

function tone(freq, dur, { type = 'triangle', at = 0, vol = 0.12 } = {}) {
  const t = ctx.currentTime + at
  const osc = ctx.createOscillator()
  const gain = ctx.createGain()
  osc.type = type
  osc.frequency.setValueAtTime(freq, t)
  gain.gain.setValueAtTime(0.0001, t)
  gain.gain.exponentialRampToValueAtTime(vol, t + 0.01)
  gain.gain.exponentialRampToValueAtTime(0.0001, t + dur)
  osc.connect(gain).connect(ctx.destination)
  osc.start(t)
  osc.stop(t + dur + 0.02)
}

const SOUNDS = {
  tap:   () => tone(720, 0.05, { vol: 0.07 }),
  vote:  () => [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.14, { at: i * 0.07 })),
  round: () => [392, 523, 659].forEach((f, i) => tone(f, 0.18, { at: i * 0.1, type: 'square', vol: 0.06 })),
  win:   () => [523, 659, 784, 659, 784, 1047].forEach((f, i) => tone(f, i === 5 ? 0.5 : 0.13, { at: i * 0.11 })),
  error: () => { tone(220, 0.12, { type: 'sawtooth', vol: 0.06 }); tone(165, 0.2, { type: 'sawtooth', at: 0.1, vol: 0.06 }) },
  ok:    () => [660, 990].forEach((f, i) => tone(f, 0.12, { at: i * 0.08 })),
  key:   () => tone(500 + Math.random() * 120, 0.04, { vol: 0.05 }),
  tick:  () => tone(1200, 0.05, { type: 'square', vol: 0.04 }),
  buzz:  () => { tone(300, 0.35, { type: 'sawtooth', vol: 0.07 }); tone(200, 0.45, { type: 'sawtooth', at: 0.05, vol: 0.05 }) },
  bye:   () => [659, 523, 392].forEach((f, i) => tone(f, 0.18, { at: i * 0.12 })),
}

export function play(name) {
  if (isMuted()) return
  try {
    ctx ||= new (window.AudioContext || window.webkitAudioContext)()
    if (ctx.state === 'suspended') ctx.resume()
    SOUNDS[name]?.()
  } catch { /* audio bloqueado hasta que haya un toque */ }
}

// Botón de sonido para la barra superior.
export function mountSoundToggle(btn) {
  const paint = () => {
    btn.textContent = isMuted() ? '🔇' : '🔊'
    btn.setAttribute('aria-label', isMuted() ? 'Activar sonido' : 'Silenciar')
  }
  btn.addEventListener('click', () => { setMuted(!isMuted()); paint(); play('tap') })
  paint()
}

// ── Números que cuentan hacia su valor ──
export function animateNumber(el, to, dur = 650) {
  const from = Number(el.dataset.val ?? 0)
  el.dataset.val = to
  if (reduced || from === to) { el.textContent = to; return }
  const t0 = performance.now()
  const step = now => {
    const k = Math.min(1, (now - t0) / dur)
    el.textContent = Math.round(from + (to - from) * (1 - Math.pow(1 - k, 3)))
    if (k < 1) requestAnimationFrame(step)
  }
  requestAnimationFrame(step)
}

// ── Confeti ──
const COLORS = ['#22C55E', '#B7D9E8', '#F59E0B', '#7C3AED', '#EF4444', '#3B82F6', '#EC4899']
let canvas, c2d, parts = [], running = false

export function confetti({ count = 120, x = 0.5, y = 0.4, spread = 1 } = {}) {
  if (reduced) return
  if (!canvas) {
    canvas = document.createElement('canvas')
    canvas.className = 'confetti-canvas'
    document.body.appendChild(canvas)
    c2d = canvas.getContext('2d')
  }
  const dpr = window.devicePixelRatio || 1
  canvas.width = innerWidth * dpr
  canvas.height = innerHeight * dpr
  c2d.setTransform(dpr, 0, 0, dpr, 0, 0)
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2
    const v = (4 + Math.random() * 9) * spread
    parts.push({
      x: x * innerWidth, y: y * innerHeight,
      vx: Math.cos(a) * v, vy: Math.sin(a) * v - 7,
      w: 6 + Math.random() * 6, h: 8 + Math.random() * 8,
      r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.35,
      color: COLORS[(Math.random() * COLORS.length) | 0], life: 0,
    })
  }
  if (!running) { running = true; requestAnimationFrame(tick) }
}

function tick() {
  c2d.clearRect(0, 0, innerWidth, innerHeight)
  parts = parts.filter(p => p.y < innerHeight + 40 && p.life < 260)
  for (const p of parts) {
    p.life++
    p.vy += 0.28
    p.vx *= 0.985
    p.x += p.vx
    p.y += p.vy
    p.r += p.vr
    c2d.save()
    c2d.translate(p.x, p.y)
    c2d.rotate(p.r)
    c2d.scale(1, Math.cos(p.life * 0.15))
    c2d.fillStyle = p.color
    c2d.fillRect(-p.w / 2, -p.h / 2, p.w, p.h)
    c2d.restore()
  }
  if (parts.length) requestAnimationFrame(tick)
  else { running = false; c2d.clearRect(0, 0, innerWidth, innerHeight) }
}

// Confeti saliendo desde un elemento.
export function confettiFrom(el, opts = {}) {
  const r = el.getBoundingClientRect()
  confetti({ x: (r.left + r.width / 2) / innerWidth, y: (r.top + r.height / 2) / innerHeight, ...opts })
}

// ── Splash a pantalla completa (ronda nueva, etc.) ──
export function splash({ kicker = '', title, sub = '', ms }) {
  const el = document.createElement('div')
  el.className = 'splash'
  el.innerHTML = `<div class="splash-inner">
      ${kicker ? `<div class="splash-kicker"></div>` : ''}
      <div class="splash-title"></div>
      ${sub ? `<div class="splash-sub"></div>` : ''}
    </div>`
  if (kicker) el.querySelector('.splash-kicker').textContent = kicker
  el.querySelector('.splash-title').textContent = title
  if (sub) el.querySelector('.splash-sub').textContent = sub
  document.body.appendChild(el)
  el.addEventListener('click', () => el.remove())
  return new Promise(res => setTimeout(() => {
    el.classList.add('is-leaving')
    setTimeout(() => { el.remove(); res() }, 350)
  }, ms ?? (reduced ? 900 : 1700)))
}

// ── Toasts ──
let toastWrap
export function toast(msg, kind = 'info', ms = 2800) {
  if (!toastWrap) {
    toastWrap = document.createElement('div')
    toastWrap.className = 'toast-wrap'
    toastWrap.setAttribute('aria-live', 'polite')
    document.body.appendChild(toastWrap)
  }
  const t = document.createElement('div')
  t.className = `toast toast-${kind}`
  t.textContent = msg
  toastWrap.appendChild(t)
  setTimeout(() => { t.classList.add('is-leaving'); setTimeout(() => t.remove(), 300) }, ms)
}

// Reinicia una animación CSS de una clase (shake, bump…).
export function pulseClass(el, cls) {
  if (!el) return
  el.classList.remove(cls)
  void el.offsetWidth
  el.classList.add(cls)
  el.addEventListener('animationend', () => el.classList.remove(cls), { once: true })
}
