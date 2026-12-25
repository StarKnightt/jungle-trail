/* One phone, one walker. Nothing from the world goes back over the socket. */
import { createRoom } from '../../sdk/src/relay-host.mjs';
import { surface, column, lcd, keys } from '../../sdk/src/surface.mjs';

const seat = { playerLabel: 'P1 PHONE', playerColor: '#9ac68a' };
const title = 'Jungle Trail';
const axis = v => Number.isFinite(v) && Math.abs(v) > 0.08 ? Math.max(-1, Math.min(1, v)) : 0;
const stops = ['Trailhead', 'Mid trail', 'Ruins', 'Temple', 'Falls'];

function menu(started, locked, serial) {
  const key = (id, label, color) => ({ id, label, color, event: 'trail', payload: { id } });
  const actions = [
    key('walk', started ? 'Resume' : 'Start walk', '#489962'),
    key('exit', 'Disconnect', '#ac5848'),
  ];
  const parts = [lcd({ size: 110, title, text: seat.playerLabel,
    sub: locked ? 'Return to the game and unlock the mouse' : 'Left stick moves. Right stick looks.' })];
  if (!locked) {
    parts.push(keys(actions, { columns: 2, shape: 'tile' }));
    if (started) {
      const places = stops.map((name, i) => key(String(i), name, '#416e63'));
      parts.push(keys(places, { columns: places.length, shape: 'tile' }));
    }
  }
  const id = locked ? 'local' : started ? 'trail' : 'start';
  return { ...seat, ...surface({ id: id + '/' + serial, root: column(parts) }) };
}

function controls(runLock) {
  return {
    ...seat, title, kind: 'gamepad', modes: ['gamepad'], completeControls: true,
    parts: { left: 'stick', right: 'stick', shoulders: 'lr' },
    captions: {
      'stick.left': 'Move', 'stick.right': 'Look', 'shoulder.left': 'Run',
      'shoulder.right': 'Jump', 'menu.start': 'Trail', 'menu.select': 'Run lock',
    },
    instruments: { lcd: [title, seat.playerLabel, runLock ? 'RUN LOCK ON' : 'L RUN   R JUMP'] },
  };
}

export function openRoom(signal) {
  return createRoom({
    game: { id: 'jungle-trail', name: title }, maxPlayers: 1,
    relay: 'https://controller.plus', peer: false, localControllers: false,
    fetchImpl: (url, init) => fetch(url, { ...init, credentials: 'omit', redirect: 'error',
      referrerPolicy: 'no-referrer', signal: AbortSignal.any([signal, init.signal]) }),
  });
}

/* The relay retains a seat on a drop. Only an explicit Start or Resume
 * activates it, even if the phone reports fingers still on the old pad. */
export function attachPhone(room, host) {
  let pad, previous, runLock, timer;
  // Give a reloaded phone a fresh surface even on the same menu. The
  // host SDK coalesces identical named surfaces for the same seat.
  let serial = 0;
  let id = room.players.keys().next().value;
  let link = room.players.get(id)?.link;
  let present = room.players.get(id)?.connected;
  let online = room.session.ready;
  const off = [];
  const listen = (target, type, fn) => off.push(target.on(type, fn));
  const connected = () => online && room.players.get(id)?.connected;
  const release = () => {
    if (host.game) host.game.walker.phone = null;
    pad = previous = null;
    runLock = false;
  };
  const show = () => {
    release();
    if (connected()) room.view(id, menu(!!host.game, host.locked(), ++serial));
    host.show(!online ? 'offline' : !id ? 'invite' : connected() ? 'paired' : 'away');
  };
  const play = async (stop) => {
    if (!connected() || host.locked() || pad) return;
    const game = await host.enter();
    if (!game) return;
    if (stop !== undefined) game.goTo(host.stops[stop]);
    game.walker.phone = pad = { x: 0, z: 0, turn: 0, tilt: 0, run: false, jump: false };
    room.view(id, controls(false));
  };

  listen(room, 'input', ({ playerId, input, recovered }) => {
    if (!pad || playerId !== id || !connected() || host.locked()) return;
    const { axes, buttons } = input;
    if (!Array.isArray(axes) || !Array.isArray(buttons)) return;
    const down = i => buttons[i] > 0.5;
    const pressed = i => !recovered && down(i) && !(previous?.[i] > 0.5);
    if (pressed(9)) return show();
    if (pressed(8)) {
      runLock = !runLock;
      room.view(id, controls(runLock));
    }
    pad.x = axis(axes[0]);
    pad.z = axis(axes[1]);
    pad.turn = axis(axes[2]);
    pad.tilt = axis(axes[3]);
    pad.run = runLock || down(4);
    if (pressed(5)) pad.jump = true;  // a tap can fit between two frames
    previous = buttons;
  });
  listen(room, 'event', ({ playerId, event, payload }) => {
    if (playerId !== id || !connected()) return;
    if (event === 'controller-leave') return host.end();
    if (event !== 'trail' || pad || host.locked()) return;
    const action = payload?.id;
    if (action === 'exit') host.end();
    else if (action === 'walk') play();
    else if (host.game && stops.some((_, i) => String(i) === action)) play(+action);
  });

  // Always read the SDK roster after reconciliation. A host reconnect can
  // restore the same link without a join. A phone reload can replace a link
  // without an intervening leave.
  function sync() {
    const first = room.players.keys().next().value;
    if (id && !room.players.has(id)) return host.end('expired');
    const current = room.players.get(id ?? first);
    const changed = !online || current?.connected !== present || current?.link !== link;
    present = current?.connected;
    online = true;
    id ??= first;
    link = current?.link;
    if (changed) show();
  }
  listen(room.session, 'state', sync);
  listen(room, 'leave', ({ playerId }) => {
    if (playerId !== id) return;
    present = false;
    show();
  });
  listen(room, 'removed', ({ playerId }) => { if (playerId === id) host.end('expired'); });
  listen(room.session, 'disconnected', () => {
    if (!room.session.reconnect) return host.end('expired');
    online = false;
    show();
  });
  listen(room, 'error', ({ code }) => {
    if (code === 'room_expired' || code === 'room_closed') host.end('expired');
    else if (online) host.end('failed');
  });
  const expires = Date.parse(room.expires);
  if (Number.isFinite(expires)) timer = setTimeout(() => host.end('expired'), expires - Date.now());
  show();

  return {
    show, play,
    close() {
      clearTimeout(timer);
      off.forEach(remove => remove());
      release();
      room.close();
    },
  };
}
