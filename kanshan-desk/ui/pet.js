const pet = document.getElementById('pet');
const bubble = document.getElementById('bubble');
const effect = document.getElementById('effect');
const toggle = document.getElementById('toggle');
const api = window.kanshan;
const run = (action, data) => api.action(action, data).catch(() => {});
let state;
let drag;
let skipClick = false;
let landingTimer;
let tapTimer;
let patUntil = 0;
let draggedClickSequence = false;

function show(next) {
  state = next;
  const now = Date.now();
  const incoming = next.bubble?.until > now;
  const patted = patUntil > now && !next.thinking && !incoming;
  const kind = drag?.moved ? 'lifted' : next.thinking ? 'thinking' :
    next.mood.until > now ? next.mood.kind : patted ? 'happy' : 'idle';
  pet.className = kind;
  window.setSkinPose(kind);
  effect.textContent = { happy: '♥', sleep: 'Zz', feed: '· ✦', thinking:'···', curious:'?', lifted:'!' }[kind] || '';
  bubble.hidden = !incoming && !patted;
  pet.toggleAttribute('data-can-greet', kind === 'idle' && bubble.hidden && !next.plan && !drag);
  const message = incoming ? next.bubble.text : patted ? '摸到啦。继续陪你待一会儿。' : '';
  if (bubble.textContent !== message) {
    bubble.textContent = message;
    bubble.scrollTop = 0;
  }
  toggle.setAttribute('aria-pressed', String(next.observing && !next.suspended));
  toggle.title = next.suspended ? '系统暂停' : next.observing ? '暂停观察' : '开始观察';
}

// Pointer pats are reversible visual feedback. Chromium alone decides whether two clicks open chat.
function cancelPat() {
  clearTimeout(tapTimer);
  if (!patUntil) return;
  patUntil = 0;
  if (state) show(state);
}
function pat() {
  if (!state || state.thinking || state.bubble?.until > Date.now()) return;
  patUntil = Date.now() + 2400;
  show(state);
  tapTimer = setTimeout(cancelPat, 2400);
}

pet.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || drag) return;
  clearTimeout(landingTimer);
  pet.removeAttribute('data-landing');
  cancelPat();
  drag = {
    x: event.clientX,
    y: event.clientY,
    screenX: event.screenX,
    screenY: event.screenY,
    id: event.pointerId,
    moved: false,
    lastMove: -Infinity,
  };
  skipClick = false;
  pet.setPointerCapture(event.pointerId);
});
// Keep the pointer anchored to the spot where the user picked up the pet.
function moveToPointer(event) {
  if (event.screenX === drag.sentX && event.screenY === drag.sentY) return;
  drag.sentX = event.screenX;
  drag.sentY = event.screenY;
  drag.lastMove = performance.now();
  void run('move', { x: event.screenX - drag.x, y: event.screenY - drag.y });
}
pet.addEventListener('pointermove', (event) => {
  if (!drag || drag.id !== event.pointerId) return;
  if (!drag.moved && Math.hypot(event.screenX - drag.screenX, event.screenY - drag.screenY) > 5) {
    drag.moved = true;
    if (state) show(state);
  }
  if (drag.moved && performance.now() - drag.lastMove >= 24) moveToPointer(event);
});
function release(event) {
  if (drag?.id !== event.pointerId) return;
  const released = event.type === 'pointerup';
  skipClick = drag.moved || !released;
  if (released && drag.moved) {
    moveToPointer(event);
    pet.setAttribute('data-landing', '');
    landingTimer = setTimeout(() => pet.removeAttribute('data-landing'), 300);
  }
  drag = null;
  if (state) show(state);
}
pet.addEventListener('pointerup', release);
pet.addEventListener('pointercancel', release);
pet.addEventListener('lostpointercapture', release);
pet.addEventListener('dragstart', event => event.preventDefault());
pet.addEventListener('click', event => {
  const suppress = skipClick && event.detail !== 0;
  if (event.detail <= 1) draggedClickSequence = false;
  skipClick = false;
  if (suppress) { draggedClickSequence = true; return; }
  cancelPat();
  if (event.detail === 0) pat();
  else if (event.detail === 1) tapTimer = setTimeout(pat, 140);
});
pet.addEventListener('dblclick', () => {
  cancelPat();
  if (!draggedClickSequence) void run('quick');
  draggedClickSequence = false;
});
pet.addEventListener('contextmenu', (event) => {
  event.preventDefault();
  cancelPat();
  void run('menu');
});
bubble.addEventListener('click', () => run('quick'));
document.getElementById('open').addEventListener('click', () => run('quick'));
document.getElementById('menu').addEventListener('click', () => run('menu'));
toggle.addEventListener('click', () => {
  if (!state?.settings.consent) void run('route', { page: 'settings' });
  else void run('observe', { enabled: !state.observing });
});
api.onState(show);
void run('ready');
