/* Node 24. Run from the game root after phone-build. The SDK fixture
 * listens on loopback. No browser, live room or GPU is needed here. */
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

const [sdk, build] = process.argv.slice(2);
if (!build) throw new Error('Usage: node tools/phone-test.mjs SDK_CHECKOUT BUILD');
const load = (root, file) => import(pathToFileURL(resolve(root, file)));
registerHooks({
  resolve(name, context, next) {
    return next(name === 'three' ? pathToFileURL(resolve(build, 'three/three.module.js')).href : name, context);
  },
});

const { networkRelay } = await load(sdk, 'tests/network-relay-fixture.mjs');
const { waitFor } = await load(sdk, 'testing/index.mjs');
const { Session } = await load(build, 'sdk/src/client.mjs');
const { parseJoinURL } = await load(build, 'sdk/src/protocol.mjs');
const { RelayRoom, NEUTRAL } = await load(build, 'sdk/src/relay-host.mjs');
const { attachPhone, openRoom } = await load(build, 'src/phone/controller.js');
const { Walker } = await load(build, 'src/player/controller.js');
const { Trail } = await load(build, 'src/world/path.js');
const { Terrain } = await load(build, 'src/world/terrain.js');
const { RuinPlan } = await load(build, 'src/world/ruins.js');
const { PerspectiveCamera } = await import('three');

test('Cancel closes the host socket before the relay welcomes it', async t => {
  const request = new AbortController();
  const hello = Promise.withResolvers();
  const socket = new EventTarget();
  socket.readyState = 1;
  socket.send = data => hello.resolve(JSON.parse(data));
  socket.close = t.mock.fn(); // No close event or welcome to unblock the handshake.
  t.mock.method(globalThis, 'WebSocket', function () {
    queueMicrotask(() => socket.dispatchEvent(new Event('open')));
    return socket;
  });
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
    assert.equal(init.referrerPolicy, 'no-referrer');
    return Response.json({ room: 'TEST', endpoint: 'ws://127.0.0.1/ws' });
  });

  const opening = openRoom(request.signal);
  assert.equal((await Promise.race([hello.promise, opening])).type, 'hello');
  request.abort();
  const closes = socket.close.mock.callCount();
  await assert.rejects(opening, { name: 'AbortError' });
  assert.equal(closes, 1);
});

test('phone controls the same walker across a phone and a host interruption', async t => {
  const trail = new Trail();
  const terrain = new Terrain(trail, undefined, new RuinPlan(trail));
  const camera = new PerspectiveCamera(58, 16 / 9, 0.08, 900);
  const walker = new Walker(camera, terrain, trail);
  const step = frames => { for (let i = 0; i < frames; i++) walker.update(1 / 60); };
  const record = label => t.diagnostic(label + ' ' + JSON.stringify({
    position: camera.position.toArray().map(v => +v.toFixed(3)),
    yaw: +camera.rotation.y.toFixed(3), pitch: +camera.rotation.x.toFixed(3),
    speed: +walker.speed.toFixed(3), jump: walker.jumpState,
  }));
  const relay = await networkRelay();
  const room = new RelayRoom(relay.created, WebSocket, { peer: false, localControllers: false });
  const phone = new Session({ ...parseJoinURL(relay.created.joinURL), peer: false, reconnect: false });
  let state, pad, locked = false;
  t.after(async () => {
    phone.close();
    pad?.close();
    room.close();
    await relay.close();
  });
  await room.session.connect();
  pad = attachPhone(room, {
    game: { walker }, enter: () => ({ walker }), locked: () => locked,
    show: status => { state = status; }, end: () => pad.close(),
  });
  assert.equal(state, 'invite');
  let view;
  phone.on('view', frame => { view = frame.view; });
  const { playerId } = await phone.connect();
  await waitFor(() => state === 'paired');
  await waitFor(() => view?.surface?.id.startsWith('trail'));
  // Reload while still on the menu. A new client needs the keys even
  // though the player and the set of actions are unchanged.
  phone.socket.close();
  await waitFor(() => state === 'away');
  view = null;
  assert.equal((await phone.connect()).playerId, playerId);
  await waitFor(() => state === 'paired' && view?.surface?.id.startsWith('trail'));
  const walk = async () => {
    phone.event('trail', { id: 'walk' });
    await waitFor(() => walker.phone && view?.kind === 'gamepad');
  };
  await walk();
  const held = NEUTRAL();
  held.axes = [0, -1, 0.25, -0.2];
  held.buttons[4] = held.buttons[5] = 1;
  step(1);
  record('start');
  phone.input(held, true);
  await waitFor(() => walker.phone.jump);
  const start = camera.position.clone(), yaw = walker.yaw;
  step(24);
  record('jump');
  assert.equal(walker.jumpState, 'airborne');
  assert.ok(camera.position.z < start.z && camera.rotation.y < yaw && camera.rotation.x > 0);
  step(60);
  record('run');
  assert.ok(walker.speed > 2 && walker.grounded);
  assert.equal(walker.enabled, false);
  assert.deepEqual(Object.keys(walker.keys), []);

  phone.socket.close();
  await waitFor(() => state === 'away');
  assert.equal(walker.phone, null);
  step(120); // ordinary inertia
  assert.ok(walker.speed < 0.001);
  record('after drop');
  const atRest = walker.pos.clone(), heading = walker.yaw;
  assert.equal((await phone.connect()).playerId, playerId);
  await waitFor(() => state === 'paired');
  let received = false;
  const off = room.on('input', ({ input }) => { if (input.buttons[4]) received = true; });
  phone.input(held, true);
  await waitFor(() => received);
  off();
  step(30);
  record('held while in menu');
  assert.equal(walker.phone, null);
  assert.equal(walker.yaw, heading);
  assert.ok(walker.pos.distanceTo(atRest) < 0.001);

  phone.input(NEUTRAL(), true);
  await walk();
  phone.input(held, true);
  await waitFor(() => walker.phone.run);
  step(8);
  assert.ok(walker.speed > 0.5);
  record('after resume');
  room.session.socket.close();
  await waitFor(() => state === 'offline');
  assert.equal(walker.phone, null);
  await waitFor(() => state === 'paired');
  assert.equal(walker.phone, null);
  await walk();
  locked = true;
  pad.show();
  let attempted = false;
  room.on('event', ({ event }) => { if (event === 'trail') attempted = true; });
  phone.event('trail', { id: 'walk' });
  await waitFor(() => attempted);
  assert.equal(walker.phone, null);
  walker.keys.KeyW = true;
  step(90);
  assert.ok(walker.speed > 1);
  phone.event('controller-leave');
  await waitFor(() => room.closed);
  assert.equal(walker.phone, null);
  assert.equal(walker.keys.KeyW, true);
});
