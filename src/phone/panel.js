import { POSTER } from '../mobile/poster.js';

const messages = {
  idle: ['Jungle Trail', 'Walk from the canopy to the falls. The scene runs on this computer and needs a desktop GPU.'],
  connecting: ['Connecting…', 'Opening a private invitation for one phone on controller.plus.'],
  invite: ['Scan to play', 'Scan this code with your phone camera. Choose Join in your browser, then Play or Skip. Keep the invitation private.'],
  paired: ['Phone paired', 'Left stick moves, right stick looks. Hold L to run or tap Select for run lock. Tap R to jump. Start opens the trail stops and disconnect option.'],
  away: ['Phone disconnected', 'Your place is saved. Return to the same phone tab within five minutes. To use another phone, disconnect here first.'],
  offline: ['Reconnecting…', 'The computer lost contact with Controller+. Phone controls have stopped. Wait here or continue with the keyboard.'],
  failed: ['Could not connect', 'Check your connection or try again in a minute. You can still play here.'],
  expired: ['Session ended', 'The invitation or reserved seat has expired. Connect again for a new code.'],
};

export function presentPhone(boot, stops) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const panel = document.createElement('dialog');
  panel.className = 'phone';
  panel.setAttribute('aria-labelledby', 'phone-title');
  panel.setAttribute('aria-describedby', 'phone-info');
  // Only constant markup here. The relay image gets an isolated image
  // decoder and the short code is always text.
  panel.innerHTML = `
    <div class="phone__card">
      <div class="phone__art">
        <img class="phone__still" alt="">
        <img class="phone__qr" alt="Scan this invitation with your phone camera" hidden>
      </div>
      <div class="phone__body">
        <p class="gate__kicker"></p>
        <h1 class="gate__title" id="phone-title" tabindex="-1" aria-live="polite"></h1>
        <p class="gate__lede" id="phone-info"></p>
        <p class="phone__code"></p>
        <button class="gate__enter"></button>
        <button class="gate__enter phone__other"></button>
        <p class="phone__terms">Connect phone sends pairing and input through controller.plus.
          Its browser controller counts usage. No app or account needed.</p>
        <p class="phone__help">Click the trail for mouse look. WASD moves, Shift runs, Space jumps.
          Press Esc to unlock, then P for phone controls.</p>
      </div>
    </div>`;
  const find = selector => panel.querySelector(selector);
  const still = find('.phone__still'), qr = find('.phone__qr');
  const code = find('.phone__code'), title = find('h1');
  const main = find('button'), other = find('.phone__other');
  still.src = POSTER;
  document.body.append(panel);
  let attempt, room, phone, game, building;

  async function enter() {
    if (!game) {
      if (building) return;
      // As on the touch gate, paint before the synchronous world build.
      building = true;
      title.textContent = 'Building the world…';
      main.hidden = other.hidden = true;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      if (!building || signal.aborted) return;
      building = false;
      try {
        game = boot();
        game.phone = { dispose };
        // The computer has already received a gesture to open the room.
        if (room) game.ambience.unlock().catch(() => {});
      } catch (err) {
        console.error('[game] world build failed:', err);
        dispose();
        const bootLabel = document.getElementById('boot');
        if (bootLabel) bootLabel.textContent = 'Check WebGL 2 support and reload Jungle Trail.';
        return;
      }
    }
    panel.close();
    return game;
  }

  const locked = () => !!document.pointerLockElement || document.hidden;
  function show(state = 'idle') {
    building = false;
    if (document.pointerLockElement) return;
    const local = ['idle', 'expired', 'failed'].includes(state);
    const paired = state === 'paired';
    const invite = state === 'invite';
    find('.gate__kicker').textContent = local ? 'Single player' : 'Jungle Trail  /  P1 PHONE';
    title.textContent = messages[state][0];
    find('#phone-info').textContent = messages[state][1];
    find('.phone__terms').hidden = !local;
    find('.phone__help').hidden = !(local || paired);
    code.textContent = '';
    qr.onload = qr.onerror = null;
    qr.hidden = true;
    qr.removeAttribute('src');
    still.hidden = false;
    if (invite) {
      if (room.joinCode) code.textContent = 'Enter code  ·  ' + room.joinCode;
      qr.onload = () => { still.hidden = true; qr.hidden = false; };
      qr.onerror = () => {
        if (!room.joinCode) return end('failed');
        title.textContent = 'Enter the code';
        find('#phone-info').textContent = 'On your phone, open controller.plus and choose Enter code.';
      };
      qr.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(room.qrSVG);
    }

    main.hidden = !local && !paired;
    other.hidden = false;
    main.textContent = game ? 'Back to trail' : 'Enter with keyboard';
    if (paired) main.textContent = game ? 'Resume' : 'Start walk';
    main.onclick = paired ? () => phone.play() : enter;
    other.textContent = paired || state === 'away' || state === 'offline' ? 'Disconnect' : 'Cancel';
    if (local) other.textContent = state === 'idle' ? 'Connect phone' : 'Retry phone connection';
    other.onclick = local ? connect : () => end();
    if (!panel.open) panel.showModal();
    title.focus();
  }

  function reset() {
    building = false;
    attempt?.abort();
    attempt = null;
    if (phone) phone.close();
    else room?.close();
    phone = room = null;
    qr.onload = qr.onerror = null;
    qr.removeAttribute('src');
    code.textContent = '';
  }

  function end(state) {
    reset();
    show(state);
  }

  async function connect() {
    const request = attempt = new AbortController();
    show('connecting');
    try {
      const { openRoom, attachPhone } = await import('./controller.js');
      if (request.signal.aborted) return;
      const opened = await openRoom(request.signal);
      if (request.signal.aborted) return opened.close();
      room = opened;
      phone = attachPhone(room, { get game() { return game; }, locked, show, end, enter, stops });
    } catch {
      if (!request.signal.aborted) end('failed');
    }
  }

  function dispose() {
    reset();
    lifetime.abort();
    panel.remove();
  }

  // A modal owns Space and arrows. Keyup still reaches the walker for
  // keys that were down before it opened.
  panel.addEventListener('keydown', e => e.stopPropagation());
  panel.addEventListener('cancel', e => {
    e.preventDefault();
    if (building) return;
    if (attempt && !(phone && game && room.players.size)) end();
    else enter();
  });
  window.addEventListener('keydown', e => {
    if (panel.open || e.code !== 'KeyP' || e.repeat || e.ctrlKey || e.altKey || e.metaKey || locked()) return;
    if (e.defaultPrevented || e.target.isContentEditable || e.target.matches?.('input, textarea, select')) return;
    if (phone) phone.show();
    else show();
  }, { signal });
  document.addEventListener('pointerlockchange', () => phone?.show(), { signal });
  document.addEventListener('visibilitychange', () => phone?.show(), { signal });
  window.addEventListener('blur', () => {
    if (game?.walker.phone) phone.show();
  }, { signal });
  window.addEventListener('pagehide', e => {
    if (!e.persisted) dispose();
    else reset();
  }, { signal });
  window.addEventListener('pageshow', e => { if (e.persisted && panel.open) show(); }, { signal });
  show();
}
