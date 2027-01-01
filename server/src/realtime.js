import { log } from './logger.js';
import { aparatFile, aparatId } from './aparat.js';
import { Server } from 'socket.io';
import { sessionLeft, tokenHash, verifyGuestToken, verifySession } from './auth.js';
import { allow, callsPerUser, SLOW_DOWN } from './ratelimit.js';
import * as presence from './presence.js';
import * as repo from './repo.js';
import { getSettings } from './settings.js';
import { randomBytes } from 'node:crypto';
import { pushCall, pushCallEnd, pushMessage } from './push.js';

const RING_TIMEOUT_MS = 35_000;
/**
 * A participant whose connection dropped (bad network, packet loss) stays in the call this long
 * before it ends for them: the app tries to reconnect three times, five seconds apart.
 */
const RECONNECT_GRACE_MS = 45_000;

/** Socket events one connection may send in ten seconds. */
const EVENTS_PER_10S = 1000;

export function createRealtime(httpServer, corsOrigin) {
  const io = new Server(httpServer, { cors: { origin: corsOrigin }, maxHttpBufferSize: 256 * 1024 });
  const userRoom = (id) => `user:${id}`;

  /**
   * Live calls. A call is a mesh: every participant connects to every other one.
   * Direct calls end when either side leaves; group calls stay open while anyone is in them,
   * and members can join late.
   * callId -> { conversationId, isGroup, title, video, startedAt,
   *             participants: Map<userId, socketId>, invited: Set<userId>, ringing: Set<userId>, timer }
   */
  const live = new Map();

  async function toMembers(conversationId, event, payload, exceptUserId) {
    for (const uid of await repo.memberIds(conversationId)) {
      if (uid !== exceptUserId) io.to(userRoom(uid)).emit(event, payload);
    }
  }

  async function contactsOf(userId) {
    return new Set(await repo.contactIds(userId));
  }

  async function broadcastPresence(userId, online) {
    const payload = { userId, online, lastSeen: Date.now() };
    // A block hides presence both ways (the chat list already sends them offline, with no last seen).
    const [contacts, blocked] = await Promise.all([contactsOf(userId), repo.blockPeers(userId)]);
    for (const uid of contacts) if (!blocked.has(uid)) io.to(userRoom(uid)).emit('presence', payload);
  }

  const callState = (callId, c) => ({
    conversationId: c.conversationId,
    callId,
    video: c.video,
    startedAt: c.startedAt,
    participants: [...c.participants.keys()],
  });

  async function toCallAudience(c, event, payload) {
    await toMembers(c.conversationId, event, payload);
    for (const uid of c.invited) io.to(userRoom(uid)).emit(event, payload);
  }

  /** Tells every member which call (if any) is running in the conversation — drives "Join call". */
  const publishState = (callId, c) => toMembers(c.conversationId, 'call:state', callState(callId, c));

  /**
   * Watch together: one link shared inside a call, played in sync by everyone. The sharer can limit
   * what the others may do (play/pause, seek, mute). Calls without a shared link have no `media`.
   */
  const mediaFor = (c) => ({ media: c.media ?? null, now: Date.now() });
  function pushMedia(callId, c) {
    const payload = { callId, ...mediaFor(c) };
    for (const sid of c.participants.values()) io.to(sid).emit('call:media', payload);
  }
  /** Brings the stored position up to now, so any change after it counts from the right place. */
  function settleMedia(m) {
    const now = Date.now();
    if (m.playing) m.position += Math.max(0, now - m.updatedAt) / 1000;
    m.updatedAt = now;
  }
  /** The sharer left the call: their link goes away for everyone still in it. */
  function dropMediaOf(callId, c, userId) {
    if (c.media && c.media.sharedBy === userId) {
      c.media = null;
      pushMedia(callId, c);
    }
  }

  /**
   * Puts the call in the conversation as a plaintext "call" message (metadata only, so it also works in
   * end-to-end encrypted chats). The sender is the caller; clients work out direction and wording.
   * A call the caller hung up while it was still ringing is logged as 'cancelled'.
   */
  async function logCall(c, row, ended, status, actorId) {
    try {
      const logStatus = status === 'missed' && actorId === row.caller_id ? 'cancelled' : status;
      const durationSec = ended?.answered_at && ended?.ended_at ? Math.round((ended.ended_at - ended.answered_at) / 1000) : 0;
      const message = await repo.addMessage(c.conversationId, row.caller_id, {
        kind: 'call',
        body: JSON.stringify({ callId: row.id, video: !!row.video, status: logStatus, durationSec }),
      });
      await toMembers(c.conversationId, 'message:new', message);
    } catch (err) {
      log.error('call log failed', { error: err });
    }
  }

  /** It stopped ringing for these people: their phones go quiet (the open apps hear it on the socket). */
  function ringOver(callId, c, userIds) {
    for (const uid of userIds) c.ringing?.delete(uid);
    pushCallEnd({ callId, userIds }).catch((error) => log.warn('push failed', { error }));
  }

  async function declineCall(callId, userId) {
    const c = live.get(callId);
    if (!c || c.roomId) return;
    ringOver(callId, c, [userId]);
    io.to(userRoom(userId)).emit('call:ring-stop', { callId }); // my other devices stop ringing too
    if (!c.isGroup || (c.ringing.size === 0 && c.participants.size <= 1)) await finishCall(callId, 'declined', userId);
  }

  async function finishCall(callId, status, actorId) {
    const c = live.get(callId);
    if (!c) return;
    live.delete(callId);
    clearTimeout(c.timer);
    ringOver(callId, c, [...(c.ringing ?? [])]);
    const row = await repo.getCall(callId);
    if (!row || (row.status !== 'ringing' && row.status !== 'active')) return;
    const finalStatus = row.status === 'active' ? 'completed' : status;
    const ended = await repo.setCallStatus(callId, finalStatus);
    await logCall(c, row, ended, finalStatus, actorId);
    await toCallAudience(c, 'call:ended', { callId, status: finalStatus, by: actorId });
    await toMembers(c.conversationId, 'call:state', { conversationId: c.conversationId, callId: null, participants: [] });
  }

  /** A meeting room was closed or expired: everyone in it is sent out. */
  function closeRoom(roomId) {
    const c = live.get(roomId);
    if (!c?.roomId) return;
    live.delete(roomId);
    clearTimeout(c.timer);
    for (const sid of c.participants.values()) io.to(sid).emit('call:ended', { callId: roomId, status: 'closed' });
  }

  async function leaveCall(callId, userId, socketId) {
    const c = live.get(callId);
    if (!c || c.participants.get(userId) !== socketId) return;
    c.participants.delete(userId);
    if (c.roomId) {
      // The room's link stays valid; only the live session goes away when the last person leaves.
      c.people.delete(userId);
      if (c.participants.size === 0) {
        live.delete(callId);
        clearTimeout(c.timer);
      } else {
        dropMediaOf(callId, c, userId);
        for (const sid of c.participants.values()) io.to(sid).emit('call:participant-left', { callId, userId });
      }
      return;
    }
    // Direct calls (and empty group calls) end; otherwise the rest keep talking.
    if (!c.isGroup || c.participants.size === 0) return finishCall(callId, 'missed', userId);
    dropMediaOf(callId, c, userId);
    for (const sid of c.participants.values()) io.to(sid).emit('call:participant-left', { callId, userId });
    await publishState(callId, c);
  }

  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token;
    const userId = await verifySession(token);
    if (userId) {
      // Nothing live until an admin-made account has picked its own password.
      if (await repo.mustChangePassword(userId).catch(() => false)) return next(new Error('password change required'));
      socket.data.userId = userId;
      socket.data.session = tokenHash(token);
      return next();
    }
    // Meeting guests: no account, allowed only into their one room.
    const guest = verifyGuestToken(token);
    if (!guest) return next(new Error('unauthorized'));
    socket.data.userId = guest.guestId;
    socket.data.guest = guest;
    next();
  });

  io.on('connection', (socket) => {
    const me = socket.data.userId;
    const guest = socket.data.guest ?? null;
    if (!guest) {
      socket.join(userRoom(me));
      socket.on('disconnect', () => void sessionLeft(socket.data.session).catch((error) => log.error('socket work failed', { error })));
      if (presence.connect(me)) broadcastPresence(me, true).catch((error) => log.error('socket work failed', { error }));
    }

    // A busy call sends bursts of signals; a script that floods the server is cut short.
    let events = 0;
    let windowEnds = 0;
    socket.use((_packet, next) => {
      const now = Date.now();
      if (now > windowEnds) {
        windowEnds = now + 10_000;
        events = 0;
      }
      if (++events <= EVENTS_PER_10S) next();
    });

    const guard = (handler) => async (payload, ack) => {
      try {
        const result = await handler(payload || {});
        if (typeof ack === 'function') ack({ ok: true, ...result });
      } catch (err) {
        if (typeof ack === 'function') ack({ ok: false, error: err.message });
      }
    };

    // ----- meeting rooms: open to anyone with the link (guests included) -----

    socket.on(
      'room:join',
      guard(async ({ code }) => {
        const room = await repo.getRoomByCode(code);
        if (!repo.roomIsOpen(room) || (guest && guest.roomId !== room.id)) throw new Error('This meeting has ended');
        const callId = room.id;
        let c = live.get(callId);
        if (!c) {
          c = {
            roomId: room.id,
            conversationId: null,
            isGroup: true,
            title: room.title,
            video: false,
            startedAt: Date.now(),
            participants: new Map(),
            people: new Map(),
            invited: new Set(),
            ringing: new Set(),
            timer: null,
          };
          live.set(callId, c);
          // Everyone is sent out when the link expires (timers cap at ~24.8 days; joins re-check anyway).
          if (room.expiresAt) c.timer = setTimeout(() => closeRoom(room.id), Math.min(Math.max(0, room.expiresAt - Date.now()), 2 ** 31 - 1));
        }
        const meUser = guest ? repo.guestUser(me, guest.name) : repo.publicUser(await repo.getUserRow(me));
        const previous = c.participants.get(me);
        if (!previous && c.participants.size >= getSettings().maxCallParticipants) throw new Error('This call is full. Try again when someone leaves.');
        c.participants.set(me, socket.id);
        c.people.set(me, meUser);
        if (previous && previous !== socket.id) io.to(previous).emit('call:ended', { callId, status: 'moved', by: me });
        for (const [uid, sid] of c.participants) {
          if (uid !== me) io.to(sid).emit('call:participant-joined', { callId, userId: me, user: meUser });
        }
        return {
          callId,
          title: c.title,
          participants: [...c.participants.keys()].filter((id) => id !== me).map((id) => c.people.get(id)),
          room: { code: room.code, ownerId: room.ownerId, expiresAt: room.expiresAt },
          me: meUser,
          ...mediaFor(c),
        };
      }),
    );

    // Lets each client time its own round trip to the server (guests too): their link, not the call's.
    socket.on('net:ping', (_payload, ack) => {
      if (typeof ack === 'function') ack(Date.now());
    });

    // Everything below needs an account.
    const member = (handler) => guard(async (payload) => {
      if (guest) throw new Error('not allowed');
      return handler(payload);
    });

    socket.on(
      'typing',
      member(async ({ conversationId, typing }) => {
        if (!(await repo.isMember(conversationId, me))) throw new Error('not a member');
        await toMembers(conversationId, 'typing', { conversationId, userId: me, typing: !!typing }, me);
      }),
    );

    // ----- calls: mesh signaling -----

    socket.on(
      'call:invite',
      member(async ({ conversationId, video }) => {
        if (!(await repo.isMember(conversationId, me))) throw new Error('not a member');
        for (const [id, c] of live) {
          if (c.conversationId === conversationId) return { callId: id, alreadyRunning: true };
        }
        const conversation = await repo.getConversation(conversationId, me);
        if (conversation.isSaved) throw new Error('You can’t call yourself');
        if (await repo.directBlocked(conversationId, me)) throw new Error('You can’t call this person');
        if (conversation.type === 'channel') throw new Error('Channels don’t have calls');
        if (!allow(callsPerUser, me)) throw new Error(SLOW_DOWN);
        const call = await repo.createCall(conversationId, me, video);
        const caller = repo.publicUser(await repo.getUserRow(me));
        const others = conversation.members.map((m) => m.id).filter((id) => id !== me);
        const c = {
          conversationId,
          isGroup: conversation.type === 'group',
          title: conversation.name,
          video: !!video,
          startedAt: Date.now(),
          participants: new Map([[me, socket.id]]),
          invited: new Set(),
          ringing: new Set(others),
          declineKeys: new Map(others.map((id) => [id, randomBytes(24).toString('base64url')])),
          timer: null,
        };
        live.set(call.id, c);
        // Ringing stops after a while; a group call keeps running if someone joined.
        c.timer = setTimeout(() => {
          const cur = live.get(call.id);
          if (!cur) return;
          for (const uid of cur.ringing) io.to(userRoom(uid)).emit('call:ring-stop', { callId: call.id });
          ringOver(call.id, cur, [...cur.ringing]);
          if (cur.participants.size <= 1) finishCall(call.id, 'missed', null).catch((error) => log.error('socket work failed', { error }));
        }, RING_TIMEOUT_MS);
        c.incoming = {
          callId: call.id,
          conversationId,
          video: !!video,
          caller,
          isGroup: c.isGroup,
          title: c.isGroup ? conversation.name : caller.displayName,
        };
        await toMembers(conversationId, 'call:incoming', c.incoming, me);
        await publishState(call.id, c);
        pushCall({
          callId: call.id,
          conversationId,
          userIds: others,
          callerName: caller.displayName,
          video: !!video,
          title: c.incoming.title,
          ringMs: RING_TIMEOUT_MS,
          stillRinging: (userId) => c.ringing.has(userId),
          declineKey: (userId) => c.declineKeys.get(userId),
        }).catch((error) => log.warn('push failed', { error }));
        return { callId: call.id };
      }),
    );

    // An app that opened (or came back online) while a call was already ringing for it.
    socket.on(
      'call:ringing',
      member(async () => ({ call: [...live.values()].find((c) => c.incoming && c.ringing.has(me))?.incoming ?? null })),
    );

    // Invite non-members through a private conversation. Access exists only in this live call.
    socket.on(
      'call:invite-guests',
      member(async ({ callId, userIds }) => {
        const c = live.get(callId);
        if (!c?.isGroup || c.participants.get(me) !== socket.id) throw new Error('not in this group call');
        const groupMembers = new Set(await repo.memberIds(c.conversationId));
        const candidates = (await repo.getPublicUsers(Array.isArray(userIds) ? userIds.slice(0, 20) : [])).filter(
          (target) => target.id !== me && !groupMembers.has(target.id) && !c.participants.has(target.id) && !c.invited.has(target.id),
        );
        // Nobody is invited across a block, either way round.
        for (const target of [...candidates]) {
          if (await repo.eitherBlocked(me, target.id)) candidates.splice(candidates.indexOf(target), 1);
        }
        const inviter = repo.publicUser(await repo.getUserRow(me));
        for (const target of candidates) {
          c.invited.add(target.id);
          const { id: directId, created } = await repo.createConversation(me, [target.id]);
          if (created) {
            for (const uid of [me, target.id]) io.to(userRoom(uid)).emit('conversation:new', await repo.getConversation(directId, uid));
          }
          const message = await repo.addMessage(directId, me, {
            kind: 'call_invite',
            body: JSON.stringify({ callId, title: c.title, inviter: inviter.displayName }),
          });
          await toMembers(directId, 'message:new', message);
        }
        return { invited: candidates };
      }),
    );

    // Answer a ringing call, or join a group call that is already running.
    socket.on(
      'call:accept',
      member(async ({ callId }) => {
        const c = live.get(callId);
        const member = c && (await repo.isMember(c.conversationId, me));
        if (!c || (!member && !c.invited.has(me))) throw new Error('call is no longer available');
        const previous = c.participants.get(me);
        if (!previous && c.isGroup && c.participants.size >= getSettings().maxCallParticipants) throw new Error('This call is full. Try again when someone leaves.');
        if (!c.isGroup && c.participants.size >= 2 && !previous) throw new Error('call is no longer available');
        // Already in it from another device: that device hangs up.
        c.participants.set(me, socket.id);
        ringOver(callId, c, [me]);
        const row = await repo.getCall(callId);
        if (row?.status === 'ringing') await repo.setCallStatus(callId, 'active');
        if (!c.isGroup) {
          clearTimeout(c.timer);
          c.ringing.clear();
        }
        await toMembers(c.conversationId, 'call:accepted', { callId, by: me, socketId: socket.id });
        if (previous && previous !== socket.id) io.to(previous).emit('call:ended', { callId, status: 'moved', by: me });
        const joinedUser = repo.publicUser(await repo.getUserRow(me));
        for (const [uid, sid] of c.participants) {
          if (uid !== me) io.to(sid).emit('call:participant-joined', { callId, userId: me, user: joinedUser });
        }
        await publishState(callId, c);
        // The newcomer opens a connection to everyone already in the call.
        const participantIds = [...c.participants.keys()].filter((id) => id !== me);
        return {
          participants: await repo.getPublicUsers(participantIds),
          video: c.video,
          isGroup: c.isGroup,
          conversationId: c.conversationId,
          // Direct conversations are named after "the other person", seen from the caller: only groups have a shared title.
          title: c.isGroup ? c.title : undefined,
          guest: !member,
          ...mediaFor(c),
        };
      }),
    );

    socket.on(
      'call:decline',
      member(async ({ callId }) => {
        await declineCall(callId, me);
      }),
    );

    socket.on(
      'call:end',
      guard(async ({ callId }) => leaveCall(callId, me, socket.id)),
    );

    // Relay WebRTC signaling: to one participant (`to`) or to all others.
    socket.on(
      'call:signal',
      guard(async ({ callId, to, data }) => {
        const c = live.get(callId);
        if (!c || c.participants.get(me) !== socket.id) throw new Error('not in this call');
        const payload = { callId, from: me, data };
        if (to) {
          const sid = c.participants.get(to);
          if (sid) io.to(sid).emit('call:signal', payload);
        } else {
          for (const [uid, sid] of c.participants) if (uid !== me) io.to(sid).emit('call:signal', payload);
        }
      }),
    );

    // ----- watch together: a shared link played in sync, with permissions set by the sharer -----
    const MEDIA_KINDS = ['youtube', 'video', 'audio', 'link'];

    socket.on(
      'call:media:share',
      guard(async ({ callId, url, kind, title }) => {
        const c = live.get(callId);
        if (!c || c.participants.get(me) !== socket.id) throw new Error('not in this call');
        const link = typeof url === 'string' ? url.trim().slice(0, 2000) : '';
        if (!/^https?:\/\//i.test(link)) throw new Error('invalid link');
        // Only the sharer ends or replaces a link; otherwise anyone could get around their permissions.
        if (c.media && c.media.sharedBy !== me) throw new Error('someone else is sharing');
        // An Aparat page is not a media file: everyone gets its video file instead, and the page to open by hand.
        const aparat = aparatId(link);
        const file = aparat && (await aparatFile(aparat).catch((error) => void log.warn('aparat link failed', { error })));
        if (aparat && !file) throw new Error('aparat unavailable');
        const meUser = c.people?.get(me) ?? (guest ? repo.guestUser(me, guest.name) : repo.publicUser(await repo.getUserRow(me)));
        // Asking took a moment: I may have left, or someone else shared meanwhile.
        if (live.get(callId) !== c || c.participants.get(me) !== socket.id) throw new Error('not in this call');
        if (c.media && c.media.sharedBy !== me) throw new Error('someone else is sharing');
        c.media = {
          id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
          url: file ? file.url : link,
          ...(file ? { page: link } : {}),
          kind: file ? 'video' : MEDIA_KINDS.includes(kind) ? kind : 'link',
          title: (typeof title === 'string' ? title.trim().slice(0, 200) : '') || file?.title || '',
          sharedBy: me,
          sharedByName: meUser?.displayName ?? '',
          playing: false,
          position: 0,
          updatedAt: Date.now(),
          // Goes up with every change people make; a heartbeat that has not seen the last one is ignored.
          rev: 0,
          muted: false,
          permissions: { playPause: true, seek: true, mute: true },
        };
        pushMedia(callId, c);
        return mediaFor(c);
      }),
    );

    socket.on(
      'call:media:control',
      guard(async ({ callId, action, value, rev }) => {
        const c = live.get(callId);
        if (!c || c.participants.get(me) !== socket.id) throw new Error('not in this call');
        const m = c.media;
        if (!m) return mediaFor(c);
        const owner = m.sharedBy === me;
        const perms = m.permissions ?? {};
        const at = value != null && Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : null;
        if (action === 'sync') {
          // Position heartbeat from the sharer's player. A late one must not undo a seek or a pause.
          if (!owner) throw new Error('not allowed');
          if (at == null || !m.playing || rev !== m.rev) return mediaFor(c);
          settleMedia(m);
          const drift = Math.abs(m.position - at);
          m.position = at;
          // The others run on the same clock: they only need to hear about it when it slipped.
          if (drift > 0.75) pushMedia(callId, c);
          return mediaFor(c);
        }
        if (action === 'play' || action === 'pause') {
          if (!owner && !perms.playPause) throw new Error('not allowed');
          settleMedia(m);
          m.playing = action === 'play';
          // Playing from another place is a seek, so it needs that permission too.
          if (at != null && (owner || perms.seek)) m.position = at;
        } else if (action === 'seek') {
          if (!owner && !perms.seek) throw new Error('not allowed');
          settleMedia(m);
          if (at != null) m.position = at;
        } else if (action === 'mute' || action === 'unmute') {
          if (!owner && !perms.mute) throw new Error('not allowed');
          m.muted = action === 'mute';
        } else {
          throw new Error('unknown media action');
        }
        m.rev += 1;
        pushMedia(callId, c);
        return mediaFor(c);
      }),
    );

    socket.on(
      'call:media:permission',
      guard(async ({ callId, permission, allowed }) => {
        const c = live.get(callId);
        if (!c || c.participants.get(me) !== socket.id) throw new Error('not in this call');
        const m = c.media;
        if (!m || m.sharedBy !== me) throw new Error('not allowed');
        if (permission === 'playPause' || permission === 'seek' || permission === 'mute') {
          m.permissions = { ...(m.permissions ?? {}), [permission]: allowed === true };
          pushMedia(callId, c);
        }
        return mediaFor(c);
      }),
    );

    socket.on(
      'call:media:stop',
      guard(async ({ callId }) => {
        const c = live.get(callId);
        if (!c || c.participants.get(me) !== socket.id) throw new Error('not in this call');
        if (!c.media || c.media.sharedBy !== me) throw new Error('not allowed');
        c.media = null;
        pushMedia(callId, c);
        return mediaFor(c);
      }),
    );

    // Back after a dropped connection: the same call continues on this new connection.
    socket.on(
      'call:rejoin',
      guard(async ({ callId }) => {
        const c = live.get(callId);
        if (!c || !c.participants.has(me)) throw new Error('call is no longer available');
        clearTimeout(c.away?.get(me));
        c.away?.delete(me);
        // Another device of mine still holding the call (e.g. it never noticed the drop) hands it over.
        const previous = c.participants.get(me);
        if (previous && previous !== socket.id) io.to(previous).emit('call:ended', { callId, status: 'moved', by: me });
        c.participants.set(me, socket.id);
        return { participants: [...c.participants.keys()].filter((id) => id !== me), ...mediaFor(c) };
      }),
    );

    socket.on('disconnect', () => {
      // A participant's connection is gone (tab closed, network lost): they get a short grace period
      // to come back (call:rejoin) before they are taken out of their calls.
      for (const [callId, c] of live) {
        if (c.participants.get(me) !== socket.id) continue;
        c.away ??= new Map();
        clearTimeout(c.away.get(me));
        c.away.set(
          me,
          setTimeout(() => {
            c.away?.delete(me);
            leaveCall(callId, me, socket.id).catch((error) => log.error('socket work failed', { error }));
          }, RECONNECT_GRACE_MS),
        );
      }
      if (!guest && presence.disconnect(me)) {
        repo.touchLastSeen(me).catch((error) => log.error('socket work failed', { error }));
        broadcastPresence(me, false).catch((error) => log.error('socket work failed', { error }));
      }
    });
  });

  return {
    io,
    closeRoom,
    /** People currently connected to one meeting room (0 when nobody is in it). */
    roomOccupancy(roomId) {
      return live.get(roomId)?.participants.size ?? 0;
    },
    /** Live calls and meeting rooms right now (admin usage). */
    liveStats() {
      let calls = 0;
      let rooms = 0;
      let inCalls = 0;
      for (const c of live.values()) {
        if (c.roomId) rooms++;
        else calls++;
        inCalls += c.participants.size;
      }
      return { liveCalls: calls, liveRooms: rooms, inCalls };
    },
    /** Running calls in the user's conversations (for "Join call" after a reload). */
    async activeCalls(userId) {
      const out = [];
      for (const [callId, c] of live) {
        if (!c.roomId && (await repo.isMember(c.conversationId, userId))) out.push(callState(callId, c));
      }
      return out;
    },
    /** Declines for the person a call's push went to; false when the key or the ringing is over. */
    async declineWithKey(callId, key) {
      const c = live.get(callId);
      const userId = typeof key === 'string' && [...(c?.declineKeys ?? [])].find(([, k]) => k === key)?.[0];
      if (!userId || !c.ringing.has(userId)) return false;
      await declineCall(callId, userId);
      return true;
    },
    async invitedCall(userId, callId) {
      const c = live.get(callId);
      if (!c || c.roomId || (!c.invited.has(userId) && !(await repo.isMember(c.conversationId, userId)))) return null;
      return { ...callState(callId, c), title: c.title, isGroup: c.isGroup };
    },
    async notifyMessage(message) {
      await toMembers(message.conversationId, 'message:new', message);
      // Devices where Flock is closed or asleep hear about it through Web Push.
      pushMessage(message).catch((error) => log.warn('push failed', { error }));
    },
    async notifyReactions(conversationId, payload) {
      await toMembers(conversationId, 'message:reactions', payload);
    },
    /** A message's text changed (edit). */
    async notifyMessageUpdated(conversationId, message) {
      await toMembers(conversationId, 'message:updated', { conversationId, message });
    },
    /** A message was removed from its conversation. */
    async notifyMessageDeleted(conversationId, messageId) {
      await toMembers(conversationId, 'message:deleted', { conversationId, messageId });
    },
    /** A message was pinned (`pinnedAt` timestamp) or unpinned (`null`). */
    async notifyPinned(conversationId, messageId, pinnedAt) {
      await toMembers(conversationId, 'message:pinned', { conversationId, messageId, pinnedAt });
    },
    async notifyRead(conversationId, userId, readAt) {
      await toMembers(conversationId, 'conversation:read', { conversationId, userId, readAt });
    },
    /** One of my per-user markers moved: my other devices follow. */
    notifyMark(userId, key, value) {
      io.to(userRoom(userId)).emit('mark', { key, value });
    },
    /** My unsent text in a chat changed on one device (`from`): the others follow. */
    notifyDraft(userId, draft) {
      io.to(userRoom(userId)).emit('draft', draft);
    },
    /** My messages waiting to be sent in a chat changed: my devices ask for them again. */
    notifyScheduled(userId, conversationId) {
      io.to(userRoom(userId)).emit('scheduled', { conversationId });
    },
    /** I am signed in on another set of devices: who shares a secret chat with me must encrypt for those. */
    async notifySecretDevices(userId) {
      for (const id of new Set([userId, ...(await repo.secretContacts(userId))])) io.to(userRoom(id)).emit('secret:devices', { userId });
    },
    /** My GIFs changed: my other devices read them again. */
    notifyGifs(userId) {
      io.to(userRoom(userId)).emit('gifs');
    },
    async notifyConversation(conversationId) {
      const ids = await repo.memberIds(conversationId);
      // A few at a time: each view takes several queries, and a big group must not fill the
      // connection pool while everyone else waits.
      for (let i = 0; i < ids.length; i += 4) {
        const batch = ids.slice(i, i + 4);
        const views = await Promise.all(batch.map((uid) => repo.getConversation(conversationId, uid)));
        batch.forEach((uid, j) => io.to(userRoom(uid)).emit('conversation:new', views[j]));
      }
    },
    /** One member's view of a conversation changed (e.g. they blocked the other person). */
    async notifyConversationTo(conversationId, userId) {
      io.to(userRoom(userId)).emit('conversation:new', await repo.getConversation(conversationId, userId));
    },
    /** A member was removed or left: their devices drop the conversation. */
    notifyRemoved(conversationId, userId) {
      io.to(userRoom(userId)).emit('conversation:removed', { conversationId });
      // Out of the chat means out of its call too: no more ringing, signaling or late joining.
      for (const [callId, c] of live) {
        if (c.conversationId !== conversationId) continue;
        c.invited?.delete(userId);
        c.ringing?.delete(userId);
        const sid = c.participants.get(userId);
        if (sid) {
          io.to(sid).emit('call:ended', { callId, status: 'removed', by: userId });
          leaveCall(callId, userId, sid).catch((error) => log.error('socket work failed', { error }));
        }
      }
    },
    /** The account's sessions were revoked: drop its live connections (they reconnect with a valid token or not at all). */
    signOutDevices(userId) {
      io.in(userRoom(userId)).disconnectSockets(true);
    },
    /** The account's sessions that are connected right now (token hashes). */
    liveSessions(userId) {
      return new Set([...(io.sockets.adapter.rooms.get(userRoom(userId)) ?? [])].map((sid) => io.sockets.sockets.get(sid)?.data.session));
    },
    /** One session signed out: only its own connections drop. */
    signOutSession(userId, session) {
      for (const sid of io.sockets.adapter.rooms.get(userRoom(userId)) ?? []) {
        const socket = io.sockets.sockets.get(sid);
        if (socket?.data.session === session) socket.disconnect(true);
      }
    },
    async broadcastUser(user) {
      const [contacts, blocked] = await Promise.all([contactsOf(user.id), repo.blockPeers(user.id)]);
      const hidden = { ...user, online: false, lastSeen: null };
      for (const uid of contacts) io.to(userRoom(uid)).emit('user:updated', blocked.has(uid) ? hidden : user);
    },
  };
}
