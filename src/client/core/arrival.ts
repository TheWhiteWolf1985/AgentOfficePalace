import { t as uiText } from '../../shared/i18n';
/**
 * Arriving: everything the office says goes through ctx.messages from here (each type's `before`
 * handlers, the store, the routers, then its `after` handlers), and arriving (a welcome, a
 * floor.enter) is handled here; the rest are registered with what they're about. Also what the page
 * says about where you are: the project in the corner and the tab's title, the connection status, and the
 * sign-ins a newcomer is greeted with.
 */
import { ATRIUM_DATA } from '../../shared/atrium-data';
import { FLOOR, WALL_HEIGHT, inWing, inElevator } from '../../shared/layout';
import { LOBBY, LOBBY_NAME, ROOF, ROOF_NAME, SERVER_ROOM, SERVER_ROOM_NAME, isFixedFloor } from '../../shared/rooftop';
import { renderTitle } from '../shared/title';
import { lastFloor, lastSpot, store, type Spot } from '../state';
import { routeAccountsMessage } from '../ui/accounts';
import { openChangesFor, routeChangesMessage } from '../ui/changes';
import { $, toast } from '../ui/dom';
import { routeElevatorMessage } from '../ui/elevator';
import { providerLabel } from '../ui/provider';
import { routePullMessage } from '../ui/pull';
import { needsSigningIn, openSignIns } from '../ui/signins';
import { openTerminalFor, routeTerminalMessage } from '../ui/terminal';
import { leaveWhiteboard, routeWhiteboardMessage } from '../features/whiteboard/ui';
import type { Ctx } from './context';
import type { CoreState } from './ctx';
import { pastTheWing } from './floors';
import type { Parts } from './parts';

export type ArrivalParts = Pick<Parts, 'worlds' | 'place' | 'travel' | 'views' | 'cards' | 'focus'>;

/**
 * Registers arriving's messages and the routers (see the order below), and what follows a server version change,
 * the floors and the project. Install it after core/travel.ts and before anything else hears a welcome.
 */
export function installArrival(ctx: Ctx, core: CoreState, parts: ArrivalParts) {
  const { net, voice, player } = ctx;
  const { inOffice, plan } = parts.worlds;
  const { placeAt, placeInCar } = parts.place;

  /** Whether the next welcome is this page's first (it puts you back where you were last time). */
  let firstWelcome = true;
  /** The server version this page was loaded with. */
  let bootVersion = '';

  net.onStatus((up) => $('conn').classList.toggle('hidden', up));
  /** Whether this page has shown someone their sign-ins yet (it greets a newcomer once). */
  let signInsGreeted = false;
  net.onMessage((msg) => ctx.messages.dispatch(msg));
  /** The floor you asked to come back to (see Net.connect), to tell if the office put you somewhere else. */
  let wasOn: string | null = null;
  ctx.messages.on(
    'welcome',
    () => {
      wasOn = store.floor ?? lastFloor();
      voice.reset();
      parts.views.seatedOnArrival();
    },
    'before',
  );
  ctx.messages.on('floor.enter', () => parts.views.seatedOnArrival(), 'before');
  ctx.messages.on('floor.enter', leaveWhiteboard, 'before');
  ctx.messages.on('worker.remove', (msg) => parts.views.sendingHome(msg.workerId), 'before');

  ctx.messages.onAny(() => parts.views.settled());
  ctx.messages.onAny(routeTerminalMessage);
  ctx.messages.onAny(routeChangesMessage);
  ctx.messages.onAny(routeAccountsMessage);
  ctx.messages.onAny(routePullMessage);
  ctx.messages.onAny(routeElevatorMessage);
  ctx.messages.onAny((msg) => routeWhiteboardMessage(msg, net));
  ctx.messages.on('welcome', (msg) => {
    const { travel } = parts;
    for (let i = 0; i < 5; i++) setTimeout(() => net.send({ t: 'ping', at: performance.now() }), 200 + i * 500);
    const mine = store.peers.get(store.you);
    if (firstWelcome && mine) {
      firstWelcome = false;
      // Where the office put you: back in the spot you left (if there's still room there), or in the elevator car.
      travel.setPlace();
      travel.syncStack();
      const aboveLobby = core.atLobby && mine.y >= ATRIUM_DATA.height;
      // Older clients may have saved a balcony, a ladder shaft or an exterior landing.
      const validOffice = !inOffice() || (mine.y >= -0.05 && mine.y < WALL_HEIGHT &&
        ((mine.x >= FLOOR.minX && mine.x <= FLOOR.maxX && mine.z >= FLOOR.minZ && mine.z <= FLOOR.maxZ) ||
          inWing(mine.x, mine.z, parts.worlds.officeWing())));
      if (lastSpot() && validOffice && !aboveLobby && !(inElevator(mine.x, mine.z) || pastTheWing(mine, parts.worlds.officeWing())) && player.fits(mine.x, mine.z, mine.y)) {
        placeAt(mine);
        travel.arrive('back');
      } else {
        // The car you were in (or nearest): the garage's, if you were down there.
        placeInCar(mine);
        travel.arrive();
      }
      floorWentWhileAway(wasOn);
    } else if (store.floor && store.floor !== wasOn) {
      // Back after the office restarted, but not on your floor: it went while the office was down.
      travel.takenAway();
      if (core.carrying) parts.cards.setCarrying(null);
      travel.arrive();
      floorWentWhileAway(wasOn);
    } else if (!store.floor || core.trip) travel.arrive();
    else {
      travel.setPlace();
      travel.syncStack();
      // Recover an invalid saved landing once on reconnect. Keep valid positions intact.
      if (inOffice() && player.pos.y < -0.1 && inElevator(player.pos.x,player.pos.z)) placeInCar();
    }
    if (voice.inVoice || voice.sharing) net.send({ t: 'voice', voice: voice.inVoice, muted: voice.muted, sharing: voice.sharing });
    if (player.seat) net.send({ t: 'sit', seat: player.seat.key });
    const carrying = core.carrying;
    if (carrying) net.send({ t: 'carry', issue: carrying.issue, title: carrying.title });
    // After a reconnect the server has forgotten which terminal we had open, and what we're doing.
    parts.focus.sendDoing(true);
    const openId = openTerminalFor();
    if (openId && store.workers.has(openId)) net.send({ t: 'worker.attach', workerId: openId });
    const watching = openChangesFor();
    if (watching && store.workers.has(watching.workerId)) net.send({ t: 'changes.watch', ...watching });
    renderProject();
    ctx.hud.refresh();
    // Back from a restart on another version: this page's code is stale, so load the new one.
    if (!bootVersion) bootVersion = msg.version;
    else if (msg.version !== bootVersion) location.reload();
    voice.syncPeers();
  });
  ctx.messages.on('floor.enter', () => {
    const { travel } = parts;
    // Not a trip of yours: the floor you were on was taken off the building, and the elevator took you away.
    if (!core.trip) travel.takenAway();
    // The card belongs to the board downstairs (or up): the office already put it back there.
    const carrying = core.carrying;
    if (carrying) {
      toast(uiText`📌 #${carrying.issue} stayed behind on the other floor's board`);
      parts.cards.setCarrying(null);
    }
    travel.arrive();
  });
  ctx.messages.on('signins', () => {
    // Someone who just joined starts here: their workers need their own Claude sign-in first.
    if (!signInsGreeted) {
      signInsGreeted = true;
      if (store.project && needsSigningIn()) openSignIns(net, uiText('Welcome! Sign in to Claude so the workers you hire run on your own plan, and to GitHub so what you do on the boards is yours.'));
    }
  });
  ctx.messages.on('signins.needed', (msg) => openSignIns(net, msg.why));
  ctx.messages.on('toast', (msg) => toast(msg.text, msg.level));



  function renderProject() {
    const p = store.project;
    renderTitle();
    if (store.floor === SERVER_ROOM) {
      $('project').classList.remove('hidden');
      $('project-name').textContent = `🗄️ ${SERVER_ROOM_NAME}`;
      $('project-meta').textContent = uiText('Server room · technical floor');
      $('project-meta').classList.remove('lobby');
      return;
    } else if (store.floor === ROOF) {
      $('project-meta').classList.remove('lobby');
      $('project-name').textContent = `🤝 ${ROOF_NAME}`;
      $('project-meta').textContent = uiText('Shared meeting room · 19 seats');
      return;
    }
    if (!p) {
      $('project-name').textContent = `🏢 ${LOBBY_NAME}`;
      $('project-meta').textContent = uiText('Ground floor · reception and lounge');
      $('project-meta').classList.add('lobby');
      return;
    }
    const n = store.floors.findIndex((f) => f.id === store.floor);
    $('project-meta').classList.remove('lobby');
    $('project-name').textContent = `🏢 ${p.name}`;
    $('project-meta').textContent = [n >= 0 && uiText`🛗 floor ${n + 1} of ${store.floors.length}`, p.branch && `⎇ ${p.branch}`, p.dir, uiText`default: ${providerLabel(p.defaultProvider, p)}`].filter(Boolean).join(' · ');
    ctx.world().setProjectName(p.name);
  }
  store.on('floors', renderProject);
  store.on('project', renderProject);

  /** Where to put you back when the office lets you in: where you are now, or before this page was loaded, where you were last time. */
  function whereNow(): Spot | null {
    return firstWelcome ? lastSpot() : parts.place.spotHere();
  }

  /** You asked to come back to floor `was`, and it's gone (taken off the building, or its checkout deleted): the office sent you up to the roof. */
  function floorWentWhileAway(was: string | null) {
    if (!was || isFixedFloor(was) || store.floor !== ROOF || store.floors.some((f) => f.id === was)) return;
    const saved = lastSpot();
    const name = saved?.floor === was && saved.name ? saved.name : uiText('Your floor');
    toast(uiText`🛗 ${name} isn't in the building any more, so the elevator brought you up to the roof`, 'warn');
  }

  return { renderProject, whereNow };
}
