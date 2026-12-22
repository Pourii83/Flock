import { useEffect, useRef, useState } from 'react';
import { TextInput, View } from 'react-native';
import { chatStore } from '@/state/chat-store';
import { t } from '@/lib/i18n';
import { colors } from '@/theme';
import { IconButton, T } from '../ui';

type Media = { owner: string; url: string; playing: boolean; muted: boolean; shared: boolean; at: number; position: number };
type Update = { callId: string; media: Media | null; now: number };

export function GRoomPlayer({ callId, me, open, close }: { callId: string; me?: string; open: boolean; close: () => void }) {
  const [url, setUrl] = useState('');
  const [state, setState] = useState<Update | null>(null);
  const [joined, setJoined] = useState(false);
  const [error, setError] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const player = useRef<HTMLVideoElement>(null);
  const media = state?.media;
  const owner = !!media && media.owner === me;
  useEffect(() => {
    const socket = chatStore.socket;
    if (!socket) return;
    const read = () => socket.emit('room:media', { callId, action: 'read' });
    const update = (next: Update) => {
      if (next.callId !== callId) return;
      if (!next.media) { setJoined(false); setError(false); setBlocked(false); }
      setState({ ...next, now: next.now - Date.now() });
    };
    socket.on('room:media-state', update);
    socket.on('connect', read);
    read();
    return () => { socket.off('room:media-state', update); socket.off('connect', read); };
  }, [callId]);
  const send = (action: string, enabled?: boolean) => {
    setError(false);
    chatStore.socket?.emit('room:media', { callId, action, enabled, url: url.trim() }, (reply: { ok: boolean }) => {
      if (!reply.ok) setError(true);
    });
  };
  const watching = owner || joined;
  useEffect(() => {
    const video = player.current;
    if (!video || !media || !state || !watching) return;
    const sync = () => {
      if (!video.readyState) return;
      const time = media.position + (media.playing ? Math.max(0, Date.now() + state.now - media.at) / 1000 : 0);
      if (time >= video.duration) { video.pause(); return; }
      if (Math.abs(video.currentTime - time) > 0.65) video.currentTime = time;
      video.muted = media.muted;
      if (!media.playing) video.pause();
      else if (video.paused) void video.play().then(() => setBlocked(false), () => setBlocked(true));
    };
    sync();
    video.addEventListener('loadedmetadata', sync);
    const timer = setInterval(sync, 3000);
    return () => { clearInterval(timer); video.removeEventListener('loadedmetadata', sync); };
  }, [media, state, watching]);
  if (!media && !open) return null;
  return (
    <View style={{ position: 'absolute', top: 70, alignSelf: 'center', width: 400, maxWidth: '92%', padding: 12, gap: 8, borderRadius: 18, backgroundColor: colors.base }}>
      <T variant="labelLg">{media ? new URL(media.url).hostname : t('Direct HTTPS audio or video link')}</T>
      {!media && <TextInput value={url} onChangeText={setUrl} placeholder="https://…" style={{ color: colors.text, padding: 8, backgroundColor: colors.surface }} />}
      {media && watching && <video ref={player} playsInline src={media.url} onError={() => setError(true)} style={{ width: '100%', maxHeight: '33vh', background: '#000' }} />}
      {error && <T color={colors.danger}>{t('Cannot play this link')}</T>}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        {!media && <IconButton name="play" label={t('Share media')} onPress={() => send('start')} />}
        {media && (!watching || blocked) && <IconButton name="play-circle" label={t('Join playback')} onPress={() => {
          setJoined(true);
          if (blocked) void player.current?.play().then(() => setBlocked(false), () => setError(true));
        }} />}
        {media && watching && (owner || media.shared) && <>
          <IconButton name={media.playing ? 'pause' : 'play'} label={media.playing ? t('Pause media') : t('Play media')} onPress={() => send(media.playing ? 'pause' : 'play')} />
          <IconButton name={media.muted ? 'volume-x' : 'volume-2'} label={media.muted ? t('Unmute') : t('Mute')} onPress={() => send('mute', !media.muted)} />
        </>}
        {owner && media && <IconButton name={media.shared ? 'unlock' : 'lock'} label={media.shared ? t('Keep controls private') : t('Allow shared controls')} onPress={() => send('grant', !media.shared)} />}
        {(!media || watching) && <IconButton name="x" label={owner ? t('Stop sharing') : t('Close')} onPress={() => { if (owner) send('stop'); setJoined(false); close(); }} />}
      </View>
    </View>
  );
}
