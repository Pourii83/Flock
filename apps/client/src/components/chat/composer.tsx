import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { LinearGradient } from 'expo-linear-gradient';
import { Image } from 'expo-image';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Animated,
  Keyboard,
  Platform,
  ScrollView,
  TextInput,
  useWindowDimensions,
  View,
  type TextInputInstance,
} from 'react-native';
import { Pressable } from '@/components/pressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { VoicePlayer } from '../voice-player';
import { canRecordVoice, microphoneAllowed, useVoiceRecorder, type VoiceClip } from '@/lib/voice-recorder';
import { SECRET_FILE_MAX_MB } from '@/lib/sealed-files';
import { setDraft, useDraft } from '@/lib/drafts';
import { getStaged, setStaged, setStagedUpload, useStaged, useStagedUpload } from '@/lib/staged-files';
import { api } from '@/lib/api';
import type { Gif } from '@/lib/gifs';
import { loadScheduled, useScheduled } from '@/lib/scheduled';
import { useSecretStatus } from '@/lib/e2e';
import { toggleMarker } from '@/lib/rich-text';
import { replyText } from '@/lib/system-message';
import type { Conversation, Message } from '@/lib/types';
import { useAuth } from '@/state/auth';
import { chatStore } from '@/state/chat-store';
import { appear, chatColumn, chatSkin, clear, colors, controlRadius, floatSurface, fonts, hoverFill, material, nestedRadius, radius } from '@/theme';
import { Avatar } from '../avatar';
import { ContextMenu } from '../context-menu';
import { EmojiPicker } from '../emoji-picker';
import { ScheduledList, ScheduleDialog } from './schedule';
import { Icon, IconButton, Tooltip, noOutline, persianFont, T, type IconName } from '../ui';
import { t, num, isRTL } from '@/lib/i18n';
import { ANDROID_BROWSER, COMPOSER_INNER_RADIUS, COMPOSER_PAD, MENTION_AT_CARET, ReplyThumb, bytesLabel, editableText, emptyInputDirection, lineBox, serverUploadLimits, touchKeyboard, uploadLimitMb } from './shared';

/** The members an @ being typed can tag, over the message box; a tap (or Enter / Tab) picks one. */
export function MentionList({
  desktop,
  members,
  active,
  onHover,
  onPick,
}: {
  desktop: boolean;
  members: Conversation['members'];
  active: number;
  onHover: (index: number) => void;
  onPick: (username: string) => void;
}) {
  return (
    <View
      {...appear}
      accessibilityRole="menu"
      style={{
        position: 'absolute',
        bottom: '100%',
        start: desktop ? 24 : 12,
        end: desktop ? undefined : 12,
        width: desktop ? 320 : undefined,
        zIndex: 21,
        marginBottom: 8,
        padding: 6,
        gap: 2,
        ...floatSurface(),
        ...(Platform.OS === 'web' ? ({ boxShadow: '0 8px 24px rgba(0,0,0,0.35)' } as object) : {}),
      }}>
      {members.map((m, i) => (
        <Pressable
          key={m.id}
          onPress={() => onPick(m.username)}
          onHoverIn={() => onHover(i)}
          accessibilityRole="menuitem"
          accessibilityLabel={`${m.displayName} @${m.username}`}
          // Keeps the focus (and the caret) in the message box.
          {...(Platform.OS === 'web' ? ({ onMouseDown: (e: any) => e.preventDefault?.() } as object) : {})}
          style={({ pressed }) => ({
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
            paddingHorizontal: 8,
            paddingVertical: 6,
            borderRadius: radius.lg,
            backgroundColor: pressed || i === active ? colors.surfaceHigh : 'transparent',
          })}>
          <Avatar user={m} size={30} showPresence={false} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <T variant="labelLg" numberOfLines={1}>
              {m.displayName}
            </T>
            <T variant="bodySm" color={colors.textMuted} numberOfLines={1} style={{ direction: 'ltr', textAlign: isRTL() ? 'right' : 'left' } as object}>
              {`@${m.username}`}
            </T>
          </View>
        </Pressable>
      ))}
    </View>
  );
}

/** Where the composer would be in a channel you only read. */
/** The bar over the message box while words are selected: each button wraps them in Telegram's mark. */
export function FormatBar({ desktop, onFormat }: { desktop: boolean; onFormat: (marker: string) => void }) {
  const items: { marker: string; label: string; icon?: IconName; glyph?: ReactNode }[] = [
    { marker: 'link', label: t('Add link'), icon: 'link' },
    { marker: '**', label: t('Bold'), icon: 'bold' },
    { marker: '__', label: t('Italic'), icon: 'italic' },
    { marker: '~~', label: t('Strikethrough'), glyph: <T style={{ fontSize: 16, lineHeight: 20, textDecorationLine: 'line-through', fontFamily: fonts.semibold }}>S</T> },
    { marker: '||', label: t('Spoiler'), icon: 'eye-off' },
    { marker: '`', label: t('Monospace'), icon: 'code' },
  ];
  return (
    <View
      {...appear}
      style={{
        position: 'absolute',
        bottom: '100%',
        start: desktop ? 24 : 12,
        zIndex: 21,
        marginBottom: 8,
        flexDirection: 'row',
        gap: 2,
        padding: 4,
        ...floatSurface({ corner: radius.pill }),
        ...(Platform.OS === 'web' ? ({ boxShadow: '0 8px 24px rgba(0,0,0,0.35)' } as object) : {}),
      }}>
      {items.map((item) => (
        <Tooltip key={item.marker} label={item.label}>
          <Pressable
            onPress={() => onFormat(item.marker)}
            accessibilityRole="button"
            accessibilityLabel={item.label}
            // Keeps the selection in the box: a mouse press here would otherwise take the focus.
            {...(Platform.OS === 'web' ? ({ onMouseDown: (e: any) => e.preventDefault?.() } as object) : {})}
            style={({ hovered, pressed }: any) => ({
              width: 36,
              height: 36,
              borderRadius: 18,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: hoverFill({ pressed, hovered }),
            })}>
            {item.glyph ?? <Icon name={item.icon as IconName} size={17} />}
          </Pressable>
        </Tooltip>
      ))}
    </View>
  );
}

/** The camera entry is for phones and tablets: a computer's browser would only open its file window. */
const cameraOffered = () => Platform.OS !== 'web' || touchKeyboard();

/** The address box for a selected word: the format bar's own float, in the same place (Flock Issues). */
function LinkBar({ desktop, url, valid, onChange, onSubmit, onClose }: { desktop: boolean; url: string; valid: boolean; onChange: (url: string) => void; onSubmit: () => void; onClose: () => void }) {
  return (
    <View
      {...appear}
      style={{
        position: 'absolute',
        bottom: '100%',
        start: desktop ? 24 : 12,
        ...(desktop ? { width: 380, maxWidth: '90%' } : { end: 12 }),
        zIndex: 21,
        marginBottom: 8,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 2,
        padding: 4,
        ...floatSurface({ corner: radius.pill }),
        ...(Platform.OS === 'web' ? ({ boxShadow: '0 8px 24px rgba(0,0,0,0.35)' } as object) : {}),
      }}>
      <View style={{ paddingStart: 12, paddingEnd: 6 }}>
        <Icon name="link" size={17} color={colors.textMuted} />
      </View>
      <TextInput
        autoFocus
        accessibilityLabel={t('Add link')}
        placeholder="https://example.com"
        placeholderTextColor={colors.textMuted}
        value={url}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        returnKeyType="done"
        submitBehavior="submit"
        onSubmitEditing={() => valid && onSubmit()}
        onKeyPress={(e) => e.nativeEvent.key === 'Escape' && onClose()}
        onChangeText={onChange}
        // An address reads left to right in Persian too.
        style={[{ flex: 1, minWidth: 0, height: 36, paddingVertical: 0, color: colors.text, fontFamily: fonts.medium, fontSize: 16, textAlign: 'left', writingDirection: 'ltr' }, noOutline]}
      />
      <IconButton name="check" label={t('Add link')} disabled={!valid} onPress={onSubmit} size={36} iconSize={17} color={valid ? colors.amberText : colors.textMuted} />
      <IconButton name="x" label={t('Cancel')} onPress={onClose} size={36} iconSize={17} />
    </View>
  );
}

/** A soft ring behind the record button that swells with the microphone's loudness, like Telegram's. */
export function RecordHalo({ level, paused, size = 52, reach = 0.55, corner }: { level: () => number; paused: boolean; size?: number; reach?: number; corner?: number }) {
  const [scale] = useState(() => new Animated.Value(1.15));
  // The recorder hands a new function every render; the loop reads whichever is current.
  const levelRef = useRef(level);
  useEffect(() => {
    levelRef.current = level;
  });
  useEffect(() => {
    let frame = 0;
    let smooth = 0;
    let last = 0;
    const tick = (now: number) => {
      // About 30 updates a second is enough for a breathing ring.
      if (now - last > 33) {
        last = now;
        const target = paused ? 0 : levelRef.current();
        smooth += (target - smooth) * (target > smooth ? 0.45 : 0.12);
        scale.setValue(1.15 + smooth * reach);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [paused, scale, reach]);
  return (
    <Animated.View
      pointerEvents="none"
      style={{ position: 'absolute', top: 0, start: 0, width: size, height: size, borderRadius: corner ?? size / 2, backgroundColor: colors.amberGlow, transform: [{ scale }] }}
    />
  );
}

export function assetPreview(asset: DocumentPicker.DocumentPickerAsset): string | null {
  const blob = (asset as { file?: Blob }).file;
  if (asset.uri?.startsWith('blob:')) return asset.uri;
  if (blob && typeof URL !== 'undefined') return URL.createObjectURL(blob);
  return asset.uri || null;
}

export function Composer({
  conversation,
  desktop,
  replyTo,
  replyQuote,
  onClearReply,
  editing,
  onCancelEdit,
  onSent,
  onEditLast,
  floating,
}: {
  conversation: Conversation;
  desktop: boolean;
  /** Liquid Glass on the web: the composer floats over the messages (a glass bar they pass under). */
  floating?: boolean;
  replyTo: Message | null;
  /** Only this part of `replyTo`'s text is quoted. */
  replyQuote?: string;
  onClearReply: () => void;
  /** Message being edited: the composer prefills it and Saves instead of Sending. */
  editing: Message | null;
  onCancelEdit: () => void;
  /** A message left the composer: the thread scrolls back down to it. */
  onSent?: () => void;
  /** Arrow-up in an empty composer: edit my last message. */
  onEditLast?: () => void;
}) {
  const { user } = useAuth();
  // A flat-chrome theme (Telegram) draws its composer as a pill with a round send button.
  const flat = chatSkin().chrome === 'flat';
  const secret = useSecretStatus(conversation, user?.id);
  const blocked = !!conversation.secret && secret?.state !== 'ready';
  // Secret chats send files too: they are encrypted on this device before upload.
  const filesAllowed = true;
  // Unsent text lives in the per-conversation draft store (restored when switching chats).
  const draft = useDraft(conversation.id);
  const [editText, setEditText] = useState<string | null>(null);
  // While editing, the composer is detached from the draft; cancel restores the draft untouched.
  const text = editing ? (editText ?? editableText(editing)) : draft;
  const setText = (value: string) => {
    if (editing) setEditText(value);
    else setDraft(conversation.id, value);
  };
  const seenEditId = useRef<string | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  /** A voice message on its way; the waiting files' own upload is kept with them, by chat. */
  const [voiceUpload, setVoiceUpload] = useState<number | null>(null);
  const filesUpload = useStagedUpload(conversation.id);
  const uploading = voiceUpload !== null || !!filesUpload;
  /** 0..1 while a file is uploading (web/desktop); null otherwise. */
  const progress = voiceUpload ?? filesUpload?.progress ?? null;
  const [uploadError, setUploadError] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  /** A file is being dragged over the app: show the drop hint while the chat is open. */
  const [dragOver, setDragOver] = useState(false);
  // Images/files staged from a paste, drop or picker: waits for Send with an optional caption. An album
  // holds as many photos and videos as the admin allows in one message (App settings).
  // They stay with the chat, like its draft; while a message is edited they wait out of sight.
  const waitingFiles = useStaged(conversation.id);
  const staged = editing ? [] : waitingFiles;
  const [maxFiles, setMaxFiles] = useState(10);
  useEffect(() => {
    let live = true;
    void serverUploadLimits().then((l) => live && setMaxFiles(l.files));
    return () => {
      live = false;
    };
  }, []);
  const inputRef = useRef<TextInputInstance>(null);
  // The side picked with Ctrl+Shift, as Windows does it: the right pair writes from the right, the left
  // pair from the left. It holds until the message is sent; without it the text's own letters decide.
  const [side, setSide] = useState<'rtl' | 'ltr' | null>(null);
  const sideKeys = useRef<'rtl' | 'ltr' | null>(null);
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const node = inputRef.current as unknown as HTMLTextAreaElement | null;
    if (!node?.addEventListener) return;
    const down = (e: KeyboardEvent) => {
      // Only the two of them: with a letter in between it was a shortcut (Ctrl+Shift+X).
      if (e.key === 'Shift' && e.ctrlKey) sideKeys.current = e.location === 2 ? 'rtl' : 'ltr';
      else if (e.key === 'Control' && e.shiftKey) sideKeys.current = e.location === 2 ? 'rtl' : 'ltr';
      else sideKeys.current = null;
    };
    const up = (e: KeyboardEvent) => {
      const picked = sideKeys.current;
      if (!picked || (e.key !== 'Shift' && e.key !== 'Control')) return;
      sideKeys.current = null;
      setSide(picked);
      // The browser may have turned the box by itself meanwhile (Chrome on Windows does, one way only).
      node.dir = picked;
    };
    node.addEventListener('keydown', down);
    node.addEventListener('keyup', up);
    return () => {
      node.removeEventListener('keydown', down);
      node.removeEventListener('keyup', up);
    };
  }, [blocked]);
  const [inputHeight, setInputHeight] = useState(50);
  // Selected words get a small formatting bar (bold, italic, …) above the box, like Telegram. It
  // outlives a blur for a moment, so a tap on the bar (which can take the focus) still lands.
  const selection = useRef({ start: 0, end: 0 });
  const [formatting, setFormatting] = useState(false);
  const formatBlur = useRef<ReturnType<typeof setTimeout> | null>(null);
  const readSelection = () => {
    const node = inputRef.current as unknown as HTMLTextAreaElement | null;
    if (Platform.OS === 'web' && node && typeof node.selectionStart === 'number') selection.current = { start: node.selectionStart, end: node.selectionEnd };
    return selection.current;
  };
  // @mentions: typing @ in a group lists the members who can be tagged; picking one writes their
  // username (Flock Issues). The caret is followed so a mention in the middle of the text works too.
  const [caret, setCaret] = useState<number | null>(null);
  const [mentionActive, setMentionActive] = useState(0);
  const [mentionClosed, setMentionClosed] = useState(false);
  const mentionMembers = useMemo(
    () => (conversation.type === 'direct' ? [] : conversation.members.filter((m) => m.id !== user?.id)),
    [conversation.type, conversation.members, user?.id],
  );
  const caretAt = Math.min(caret ?? text.length, text.length);
  const atMatch = mentionMembers.length && !mentionClosed ? MENTION_AT_CARET.exec(text.slice(0, caretAt)) : null;
  const mentionQuery = atMatch ? atMatch[2]!.toLowerCase() : null;
  const mentionList =
    mentionQuery === null
      ? []
      : mentionMembers
          .filter((m) => m.username.toLowerCase().startsWith(mentionQuery) || m.displayName.toLowerCase().split(/\s+/).some((w) => w.startsWith(mentionQuery)))
          .slice(0, 6);
  const mentionIndex = Math.min(mentionActive, Math.max(0, mentionList.length - 1));
  const pickMention = (username: string) => {
    if (!atMatch) return;
    const start = caretAt - atMatch[2]!.length - 1;
    const insert = `@${username} `;
    const next = text.slice(0, start) + insert + text.slice(caretAt);
    const at = start + insert.length;
    pendingSelection.current = { text: next, start: at, end: at };
    setCaret(at);
    setMentionActive(0);
    onChange(next);
  };
  const [link, setLink] = useState<{ start: number; end: number; url: string; source: string } | null>(null);
  const applyFormat = (marker: string) => {
    const { start, end } = readSelection();
    if (end <= start) return;
    if (marker === 'link') {
      setLink({ start, end, url: '', source: text });
      setFormatting(false);
      return;
    }
    const next = toggleMarker(text, start, end, marker);
    selection.current = { start: next.start, end: next.end };
    pendingSelection.current = next;
    onChange(next.text);
  };
  // Put the same words back under the selection once the new text is in the box (writing the value
  // moves the caret to the end).
  const pendingSelection = useRef<{ text: string; start: number; end: number } | null>(null);
  useLayoutEffect(() => {
    const want = pendingSelection.current;
    if (!want || want.text !== text) return;
    pendingSelection.current = null;
    const node = inputRef.current as unknown as (HTMLTextAreaElement & { setSelection?: (a: number, b: number) => void }) | null;
    node?.focus();
    if (Platform.OS === 'web') node?.setSelectionRange?.(want.start, want.end);
    else node?.setSelection?.(want.start, want.end);
  }, [text]);
  // A phone held sideways has little height: the emoji panel is shorter there.
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  // Which edge of a long message has more text past it: that edge fades instead of showing a bar.
  const [inputMore, setInputMore] = useState<'none' | 'top' | 'bottom' | 'both'>('none');
  const nativeInputContent = useRef(0);
  const nativeInputOffset = useRef(0);
  const moreFrom = (top: number, visible: number, total: number) => {
    const up = top > 1;
    const down = top + visible < total - 1;
    setInputMore(up && down ? 'both' : up ? 'top' : down ? 'bottom' : 'none');
  };
  const insets = useSafeAreaInsets();
  // With the keyboard up the bottom of the screen is the keyboard, not the gesture bar: no room for it
  // under the composer, or an empty strip sat between the two (Android).
  const [keyboardUp, setKeyboardUp] = useState(false);
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const show = Keyboard.addListener('keyboardDidShow', () => setKeyboardUp(true));
    const hide = Keyboard.addListener('keyboardDidHide', () => setKeyboardUp(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  const hasStaged = staged.length > 0;
  const canSend = !uploading && !savingEdit && (text.trim().length > 0 || (hasStaged && !editing) || editing?.kind === 'file');
  // Voice messages (web/desktop): with nothing typed, the send button becomes a microphone.
  const voice = useVoiceRecorder();
  // Nothing scrolls while recording (styled in theme.ts).
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined' || !voice.recording) return;
    document.documentElement.dataset.recording = '1';
    return () => {
      delete document.documentElement.dataset.recording;
    };
  }, [voice.recording]);
  // Phones: hold the mic to record, let go to get the clip ready (play it back, then send or delete).
  const [ready, setReady] = useState<{ clip: VoiceClip; url: string } | null>(null);
  const voiceClip = ready?.clip ?? null;
  const voiceUrl = ready?.url ?? null;
  /** Keeps (or drops, with null) the recorded clip, with a local URL to play it back. */
  const setVoiceClip = (clip: VoiceClip | null) =>
    setReady((prev) => {
      if (prev) URL.revokeObjectURL(prev.url);
      return clip ? { clip, url: URL.createObjectURL(clip.file) } : null;
    });
  const holding = useRef(false);
  const heldPress = useRef(false);
  // A recording locked by swiping up keeps going after the finger is lifted (user request).
  const [locked, setLocked] = useState(false);
  const lockedRef = useRef(false);
  const holdStartY = useRef<number | null>(null);
  const setLock = (value: boolean) => {
    lockedRef.current = value;
    setLocked(value);
  };
  const showMic = canRecordVoice && filesAllowed && !text.trim() && !hasStaged && !editing && !uploading && !voiceClip;
  const stopToPreview = async () => {
    const clip = await voice.stop();
    if (clip) setVoiceClip(clip);
    else setUploadError(t('Hold the microphone button to record'));
    setLock(false);
  };
  const startHold = async (event?: any) => {
    if (!showMic) return;
    holding.current = true;
    heldPress.current = true;
    setLock(false);
    holdStartY.current = event?.nativeEvent?.pageY ?? event?.nativeEvent?.clientY ?? null;
    // First use: the permission prompt would cut the hold short, so this touch only asks for it.
    try {
      if (!(await microphoneAllowed())) {
        holding.current = false;
        setUploadError(t('Microphone allowed. Now hold the button to record.'));
        return;
      }
    } catch {
      holding.current = false;
      setUploadError(t('The microphone isn’t available. Allow it in the browser and try again.'));
      return;
    }
    if (!holding.current) return;
    setUploadError('');
    await startVoice();
    // Let go before the microphone was ready: end right away (too short, so nothing is kept).
    if (!holding.current) void stopToPreview();
  };
  const endHold = () => {
    holding.current = false;
    // Locked: lifting the finger only ends the hold, not the recording.
    if (voice.recording && !lockedRef.current) void stopToPreview();
    // The click that may follow this release must not send; one that never comes (a long touch
    // has none) mustn't swallow the next real tap either.
    setTimeout(() => {
      heldPress.current = false;
    }, 400);
  };
  // Web: a finger (or the mouse) dragged up while recording locks it, so letting go keeps it going.
  useEffect(() => {
    if (Platform.OS !== 'web' || !voice.recording || locked) return;
    const onMove = (event: PointerEvent) => {
      const from = holdStartY.current;
      if (from == null || lockedRef.current) return;
      if (from - event.clientY > 60) {
        lockedRef.current = true;
        setLocked(true);
      }
    };
    window.addEventListener('pointermove', onMove);
    return () => window.removeEventListener('pointermove', onMove);
  }, [voice.recording, locked]);

  const startVoice = async () => {
    setUploadError('');
    setEmojiOpen(false);
    try {
      await voice.start();
    } catch {
      setUploadError(t('The microphone isn’t available. Allow it in the browser and try again.'));
    }
  };
  const sendVoice = async (ready?: VoiceClip) => {
    const clip = ready ?? (await voice.stop());
    if (!clip) return;
    setVoiceUpload(0);
    try {
      await chatStore.sendFile(
        conversation.id,
        { uri: '', name: clip.file.name, size: clip.file.size, mimeType: clip.file.type, lastModified: clip.file.lastModified, file: clip.file } as DocumentPicker.DocumentPickerAsset,
        replyTo,
        undefined,
        (f) => setVoiceUpload(f),
        clip.waveform,
        clip.seconds,
      );
      setVoiceClip(null);
      onClearReply();
      onSent?.();
    } catch (e) {
      setUploadError(e instanceof Error ? e.message : t('Could not upload file'));
    } finally {
      setVoiceUpload(null);
    }
  };
  /** The round button: send text or a ready voice clip; on desktop also start/finish a recording. */
  const mainAction = () => {
    // The release of a hold-to-record press isn't a "send".
    if (heldPress.current) {
      heldPress.current = false;
      return;
    }
    if (voiceClip) return void sendVoice(voiceClip);
    if (voice.recording) return void sendVoice();
    if (showMic) {
      if (desktop) void startVoice();
      else setUploadError(t('Hold the microphone button to record'));
      return;
    }
    send();
  };
  const mainIcon: IconName = voice.recording && (desktop || locked) ? 'send' : voiceClip ? 'send' : showMic || voice.recording ? 'mic' : editing ? 'check' : 'send';
  const mainEnabled = canSend || showMic || voice.recording || !!voiceClip;

  useLayoutEffect(() => {
    if (Platform.OS !== 'web') return;
    // scrollHeight cannot shrink below a fixed textarea height; measure it unconstrained.
    const node = inputRef.current as unknown as HTMLTextAreaElement | null;
    if (!node) return;
    const previous = node.style.height;
    node.style.height = '0px';
    const height = node.scrollHeight;
    node.style.height = previous;
    setInputHeight(Math.min(140, Math.max(50, height)));
    // Typing on the last line keeps the box scrolled to its end (the caret's line used to sit half under
    // the bottom fade); changing words higher up leaves the scroll alone (user request).
    const onLastLine = !node.value.slice(node.selectionEnd ?? node.value.length).includes('\n');
    // After the new height is applied, see which edges have more text beyond them.
    const frame = requestAnimationFrame(() => {
      if (onLastLine && document.activeElement === node) node.scrollTop = node.scrollHeight;
      moreFrom(node.scrollTop, node.clientHeight, node.scrollHeight);
    });
    return () => cancelAnimationFrame(frame);
  }, [text]);
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const node = inputRef.current as unknown as HTMLTextAreaElement | null;
    if (!node?.addEventListener) return;
    const onScroll = () => moreFrom(node.scrollTop, node.clientHeight, node.scrollHeight);
    node.addEventListener('scroll', onScroll, { passive: true });
    return () => node.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    if (replyTo) inputRef.current?.focus();
  }, [replyTo, replyQuote]);

  // Entering edit mode prefills the input once; store updates must not clobber the typed text.
  useEffect(() => {
    if (!editing) { seenEditId.current = null; return; }
    if (seenEditId.current === editing.id) return;
    seenEditId.current = editing.id;
    setEditText(editableText(editing));
    setEmojiOpen(false);
    const end = editableText(editing).length;
    requestAnimationFrame(() => {
      if (seenEditId.current !== editing.id) return;
      const box = inputRef.current as unknown as (HTMLTextAreaElement & { setSelection?: (a: number, b: number) => void }) | null;
      box?.focus();
      if (Platform.OS === 'web') box?.setSelectionRange(end, end);
      else box?.setSelection?.(end, end);
    });
  }, [editing]);

  const saveEdit = async () => {
    const body = text.trim();
    if (!editing || (!body && editing.kind !== 'file') || savingEdit) return;
    setSavingEdit(true);
    setUploadError('');
    try {
      await chatStore.editMessage(editing, body);
      onCancelEdit();
      setEditText(null);
      inputRef.current?.focus();
    } catch (e) {
      setUploadError(e instanceof Error ? e.message : t('Could not save changes'));
    } finally {
      setSavingEdit(false);
    }
  };

  const onChange = (value: string) => {
    setText(value);
    setMentionClosed(false);
    if (Platform.OS === 'web') setCaret(readSelection().end);
    if (!editing) chatStore.notifyTyping(conversation.id, value.length > 0);
  };

  const insertEmoji = (emoji: string) => {
    setText(text + emoji);
    // On phones the panel takes the keyboard's place, so focusing would bring the keyboard back.
    if (desktop) inputRef.current?.focus();
  };

  const sendGif = (gif: Gif) => {
    setEmojiOpen(false);
    setUploadError('');
    onClearReply();
    chatStore.sendGif(conversation.id, gif, replyTo).catch((e) => setUploadError(e instanceof Error ? e.message : t('Something went wrong')));
  };

  /** Phones: the emoji panel replaces the keyboard (never both); desktop: a floating panel. */
  const toggleEmoji = () => {
    if (emojiOpen) {
      setEmojiOpen(false);
      if (!desktop) inputRef.current?.focus();
      return;
    }
    if (!desktop) {
      inputRef.current?.blur();
      Keyboard.dismiss();
    }
    setEmojiOpen(true);
  };

  const checkSize = async (asset: DocumentPicker.DocumentPickerAsset) => {
    const serverMax = await uploadLimitMb();
    const maxMb = conversation.secret ? Math.min(serverMax, SECRET_FILE_MAX_MB) : serverMax;
    if ((asset.size ?? 0) > maxMb * 1024 * 1024) {
      setUploadError(t('Files can be up to {n} MB', { n: num(maxMb) }));
      return false;
    }
    return true;
  };

  const isVisualMedia = (asset: DocumentPicker.DocumentPickerAsset) =>
    !!asset.mimeType?.startsWith('image/') || !!asset.mimeType?.startsWith('video/');

  /** Pasting, picking or dropping files stages them (an album of up to `maxFiles` photos and videos) for Send. */
  const stageAssets = async (assets: DocumentPicker.DocumentPickerAsset[]) => {
    setUploadError('');
    for (const asset of assets) {
      if (!(await checkSize(asset))) return;
    }
    if (!assets.length) return;
    const prev = getStaged(conversation.id);
    // Everything joins what is being prepared, files too (Flock Issues: of two dropped files only one
    // was sent). Photos and videos alone go as one album; with other files each goes as its own message.
    const wanted = [...prev.map((p) => p.asset), ...assets];
    if (wanted.length > maxFiles) setUploadError(t('Up to {n} files in one message', { n: num(maxFiles) }));
    const keep = prev.slice(0, maxFiles);
    const added = assets.slice(0, Math.max(0, maxFiles - keep.length)).map((asset) => ({ asset, preview: assetPreview(asset) }));
    setStaged(conversation.id, [...keep, ...added]);
    setEmojiOpen(false);
    // The message box is the caption: one box and one send button for the whole send.
    setTimeout(() => inputRef.current?.focus(), 50);
  };

  const removeStagedAt = (index: number) => {
    setStaged(conversation.id, getStaged(conversation.id).filter((_, i) => i !== index));
  };

  const cancelStaged = () => {
    setStaged(conversation.id, []);
    setUploadError('');
  };

  const sendStaged = async () => {
    if (!staged.length || uploading) return;
    for (const item of staged) {
      if (!(await checkSize(item.asset))) return;
    }
    setUploadError('');
    const controller = new AbortController();
    const at = (progress: number) => {
      if (!controller.signal.aborted) setStagedUpload(conversation.id, { progress, controller });
    };
    at(0);
    try {
      const assets = staged.map((s) => s.asset);
      if (assets.every(isVisualMedia)) {
        await chatStore.sendFiles(conversation.id, assets, replyTo, text.trim(), at, controller.signal);
      } else {
        // Files with other files: one message each, in order, the reply on the first and the caption
        // on the last (as Telegram sends a group of documents).
        for (let i = 0; i < assets.length; i++) {
          await chatStore.sendFiles(
            conversation.id,
            [assets[i]!],
            i === 0 ? replyTo : null,
            i === assets.length - 1 ? text.trim() : '',
            (f) => at((i + f) / assets.length), controller.signal,
          );
          // Sent: off the list, so a failure further on doesn't send it again on retry.
          setStaged(conversation.id, getStaged(conversation.id).slice(1));
        }
      }
      cancelStaged();
      setText('');
      setSide(null);
      onClearReply();
      onSent?.();
      inputRef.current?.focus();
    } catch (e) {
      if (!controller.signal.aborted) setUploadError(e instanceof Error ? e.message : t('Could not upload file'));
    } finally {
      setStagedUpload(conversation.id, null);
    }
  };

  // The paperclip asks first: the gallery (photos and videos) or any file (user request).
  const attachRef = useRef<ComponentRef<typeof View>>(null);
  const [attachMenu, setAttachMenu] = useState<{ x: number; y: number; bottom: number } | null>(null);
  const openAttachMenu = () => {
    const node = attachRef.current;
    if (!node) return void pickFile();
    // Right above the paperclip, lined up with whichever edge of it faces the middle of the window, so
    // the menu opens over the button instead of off to one side (user report).
    node.measureInWindow((x, y, width) => {
      const menuWidth = 200;
      const menuHeight = 10 + (cameraOffered() ? 3 : 2) * 44;
      const towardEnd = x + width / 2 > windowWidth / 2;
      // Hung from the bottom edge: when a phone keyboard closes the box drops to the bottom and the menu
      // keeps its place right above it, instead of staying in mid-screen (user report).
      setAttachMenu({ x: Math.max(8, towardEnd ? x + width - menuWidth : x), y: Math.max(8, y - menuHeight - 6), bottom: windowHeight - y + 6 });
    });
  };
  const pickMedia = async () => {
    setUploadError('');
    // The web has no gallery of its own: the browser's picker, limited to pictures and videos, opens
    // the phone's gallery there.
    if (Platform.OS === 'web') {
      const picked = await DocumentPicker.getDocumentAsync({ type: ['image/*', 'video/*'], multiple: maxFiles > 1, base64: false });
      if (!picked.canceled && picked.assets.length) await stageAssets(picked.assets);
      return;
    }
    const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images', 'videos'], quality: 1, allowsMultipleSelection: maxFiles > 1, selectionLimit: maxFiles });
    const list = picked.canceled ? [] : picked.assets ?? [];
    if (!list.length) return;
    await stageAssets(
      list.map((item) => {
        const video = item.type === 'video';
        return {
          uri: item.uri,
          name: item.fileName || (video ? `video-${Date.now()}.mp4` : `photo-${Date.now()}.jpg`),
          size: item.fileSize,
          mimeType: item.mimeType || (video ? 'video/mp4' : 'image/jpeg'),
          lastModified: Date.now(),
        } as DocumentPicker.DocumentPickerAsset;
      }),
    );
  };
  /** Takes a picture with the phone's camera; it waits in the composer like a chosen one (Flock Issues). */
  const takePhoto = async () => {
    setUploadError('');
    try {
      if (!(await ImagePicker.requestCameraPermissionsAsync()).granted) return setUploadError(t('Allow Flock to use the camera in the phone’s settings.'));
      const taken = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 1, cameraType: ImagePicker.CameraType.back });
      const photo = taken.canceled ? null : taken.assets?.[0];
      if (!photo) return;
      await stageAssets([
        {
          uri: photo.uri,
          name: photo.fileName || `photo-${Date.now()}.jpg`,
          size: photo.fileSize,
          mimeType: photo.mimeType || 'image/jpeg',
          lastModified: Date.now(),
          ...(photo.file ? { file: photo.file } : {}),
        } as DocumentPicker.DocumentPickerAsset,
      ]);
    } catch {
      setUploadError(t('Could not open the camera'));
    }
  };
  const pickFile = async () => {
    setUploadError('');
    const picked = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true, multiple: maxFiles > 1, base64: false });
    if (picked.canceled) return;
    // Any file (image, zip, document, …) waits in the composer for Send/Cancel, like Telegram.
    if (picked.assets.length) await stageAssets(picked.assets);
  };

  /** Send button / Enter: saves an edit, uploads staged attachments, or sends the typed message. */
  const send = () => {
    if (editing) {
      void saveEdit();
      return;
    }
    if (hasStaged) {
      void sendStaged();
      return;
    }
    const body = text.trim();
    if (!body) return;
    setText('');
    chatStore.notifyTyping(conversation.id, false);
    chatStore.send(conversation.id, body, replyTo, replyQuote);
    setSide(null);
    onClearReply();
    onSent?.();
    // Desktop keeps the box focused for the next message. Phones: an open emoji panel stays open after
    // sending, so the system keyboard doesn't pop up under it (user report); only the keyboard case
    // refocuses the box.
    if (desktop || !emojiOpen) inputRef.current?.focus();
  };

  // ---------- sending later: hold (or right-click) the send button, like Telegram (Flock Issues) ----------
  const scheduled = useScheduled(conversation.id, !conversation.secret);
  const [scheduledOpen, setScheduledOpen] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const sendRef = useRef<ComponentRef<typeof View>>(null);
  const [sendMenu, setSendMenu] = useState<{ x: number; y: number; bottom: number } | null>(null);
  // Texts only: a file would have to be uploaded and kept until then. Never a secret chat's words.
  const canSchedule = !editing && !hasStaged && !conversation.secret && !voice.recording && !voiceClip && canSend;
  const openSendMenu = () => {
    if (!canSchedule) return;
    sendRef.current?.measureInWindow((x, y, width) => {
      const menuWidth = 220;
      const towardEnd = x + width / 2 > windowWidth / 2;
      setSendMenu({ x: Math.max(8, towardEnd ? x + width - menuWidth : x), y: Math.max(8, y - 60), bottom: windowHeight - y + 6 });
    });
  };
  const schedule = async (sendAt: number) => {
    setScheduling(false);
    const body = text.trim();
    if (!body) return;
    setUploadError('');
    try {
      await api.schedule(conversation.id, { body, sendAt, replyToId: replyTo?.id, replyQuote });
      setText('');
      setSide(null);
      chatStore.notifyTyping(conversation.id, false);
      onClearReply();
      void loadScheduled(conversation.id);
    } catch (e) {
      setUploadError(e instanceof Error ? e.message : t('Something went wrong'));
    }
  };
  const scheduledButton = (size: number, iconSize?: number) =>
    scheduled.length > 0 && !editing ? (
      <Tooltip label={t('Scheduled messages')} style={{ alignSelf: 'center' }}>
        <IconButton name="calendar" label={t('Scheduled messages')} onPress={() => setScheduledOpen(true)} size={size} iconSize={iconSize} rounded={controlRadius(COMPOSER_INNER_RADIUS)} color={scheduled.some((m) => m.failed) ? colors.danger : colors.amberText} />
      </Tooltip>
    ) : null;

  // Ctrl+V with image(s) on the clipboard stages them for a caption (works even if focused outside another input).
  const stageRef = useRef(stageAssets);
  useEffect(() => {
    stageRef.current = stageAssets;
  });
  useEffect(() => {
    if (Platform.OS !== 'web' || blocked || !filesAllowed || typeof window === 'undefined') return;
    const node = inputRef.current as unknown as HTMLTextAreaElement | null;
    const onPaste = (event: ClipboardEvent) => {
      const target = event.target as HTMLElement | null;
      const active = document.activeElement as HTMLElement | null;
      const inComposer = !!node && (target === node || active === node);
      const inOtherInput = !inComposer && (active?.tagName === 'INPUT' || active?.tagName === 'TEXTAREA' || active?.isContentEditable);
      if (inOtherInput) return;
      const data = event.clipboardData;
      if (!data) return;
      // Word, Excel and web pages also put a picture of the copied text on the clipboard: text wins, so it pastes as text.
      if (data.getData('text/plain')) return;
      const fromItems = Array.from(data.items ?? [])
        .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
        .map((item) => item.getAsFile())
        .filter((f): f is File => !!f);
      const fromFiles = fromItems.length
        ? fromItems
        : Array.from(data.files ?? []).filter((f) => f.type.startsWith('image/'));
      if (!fromFiles.length) return;
      event.preventDefault();
      const assets = fromFiles.map((file, idx) => {
        const ext = file.type.split('/')[1]?.replace('jpeg', 'jpg').replace(/\+.*/, '') || 'png';
        const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
        const name = file.name && file.name !== 'image.png' ? file.name : `pasted-${stamp}${fromFiles.length > 1 ? `-${idx + 1}` : ''}.${ext}`;
        const named = new File([file], name, { type: file.type });
        return {
          uri: '', // unused on web: the upload sends `file`
          name,
          size: named.size,
          mimeType: named.type,
          lastModified: named.lastModified,
          file: named,
        };
      });
      void stageRef.current(assets);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [blocked, filesAllowed]);

  // Drag file(s) from the OS onto the chat: stage them for a caption, same as paste/pick.
  useEffect(() => {
    if (Platform.OS !== 'web' || blocked || !filesAllowed) return;
    const hasFiles = (event: DragEvent) => !!event.dataTransfer && Array.from(event.dataTransfer.types).includes('Files');
    const onDragOver = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      setDragOver(true);
    };
    const onDragLeave = (event: DragEvent) => {
      // relatedTarget is set while moving between elements; only a window leave ends the drag.
      if (event.relatedTarget) return;
      setDragOver(false);
    };
    const onDrop = (event: DragEvent) => {
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (!files.length) return;
      event.preventDefault();
      setDragOver(false);
      const assets = files.map((file) => {
        const ext = file.type.split('/')[1]?.replace('jpeg', 'jpg').replace(/\+.*/, '') || 'bin';
        return {
          uri: '', // unused on web: the upload sends `file`
          name: file.name || `dropped-${Date.now()}.${ext}`,
          size: file.size,
          mimeType: file.type || 'application/octet-stream',
          lastModified: file.lastModified,
          file,
        };
      });
      void stageRef.current(assets);
    };
    const onDragEnd = () => setDragOver(false);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    window.addEventListener('dragend', onDragEnd);
    return () => {
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
      window.removeEventListener('dragend', onDragEnd);
    };
  }, [blocked, filesAllowed]);


  // Just "Message", like other messengers (Saved Messages keeps its own hint).
  const placeholder = conversation.isSaved ? t('Write a note…') : t('Message');
  // Secret chat not usable on this device yet: the banner above says why.
  if (blocked) return null;
  // Floating: each piece (the text box, the reply/edit bar, an attachment) is its own pane of glass
  // over the messages, opaque enough to read and blurred behind.
  const glassPanel: object = floating
    ? {
        backgroundColor: colors.panel,
        ...material('float'),
        // Telegram Web: solid rounded panels lifted off the wallpaper by a soft shadow.
        ...(flat ? ({ boxShadow: '0 1px 8px 1px rgba(0, 0, 0, 0.12)', borderWidth: 0 } as object) : null),
      }
    : {};

  // Telegram: the message being edited or answered sits inside the text box, on top of the line you
  // type on, not in a panel of its own above it (Flock Issues).
  const stripLabel = editing
    ? t('Editing message')
    : replyTo
      ? replyQuote
        ? t('Quoting {name}', { name: chatStore.memberName(conversation.id, replyTo.senderId) })
        : t('Replying to {name}', { name: chatStore.memberName(conversation.id, replyTo.senderId) })
      : null;
  const strip = stripLabel ? (
    <View {...appear} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 8, paddingStart: 14, paddingEnd: 8 }}>
      <View style={{ width: 3, alignSelf: 'stretch', borderRadius: 2, backgroundColor: colors.amber }} />
      {!editing && !!replyTo && !replyQuote && <ReplyThumb attachment={replyTo.attachment} />}
      <View style={{ flex: 1, minWidth: 0 }}>
        <T variant="label" color={colors.amberText} numberOfLines={1}>
          {stripLabel}
        </T>
        <T variant="body" color={colors.textMuted} numberOfLines={1} style={!editing && replyQuote ? { fontStyle: 'italic' } : undefined}>
          {editing ? editing.body : replyQuote ? `“${replyQuote}”` : replyTo ? replyText(replyTo) : ''}
        </T>
      </View>
      {editing ? (
        <Tooltip label={t('Cancel edit')}>
          <IconButton
            name="x"
            label={t('Cancel edit')}
            onPress={() => {
              onCancelEdit();
              setEditText(null);
              inputRef.current?.focus();
            }}
            size={32}
            iconSize={16}
          />
        </Tooltip>
      ) : (
        <IconButton name="x" label={t('Cancel reply')} onPress={onClearReply} size={32} iconSize={16} />
      )}
    </View>
  ) : null;
  const tall = !!strip || (!!text && inputHeight > 60);
  const boxBorder = flat ? 1 : 1.5;

  return (
    <View
      style={{
        // Telegram Web: the composer is as wide as the conversation column, centred.
        ...(flat && desktop ? { alignSelf: 'center', width: '100%', maxWidth: chatColumn(48) } : null),
        // Phones: like Telegram, the box runs almost edge to edge and close to the bottom.
        paddingHorizontal: desktop ? 24 : 8,
        paddingTop: desktop ? 10 : 8,
        paddingBottom: desktop ? 18 : keyboardUp ? 8 : Math.max(insets.bottom, 8),
        // Floating (Liquid Glass, web): no bar at all, only the text box and its panels float over the
        // messages as glass (user request, like Telegram).
        backgroundColor: floating ? 'transparent' : desktop ? colors.canvas : colors.barDeep,
        ...(floating ? {} : material('chrome')),
        borderTopWidth: desktop && !floating ? 1 : 0,
        borderTopColor: colors.surfaceHigh,
        gap: 10,
        position: 'relative',
        // The record halo may reach past the screen's side; it is cut there instead of widening the page.
        ...(Platform.OS === 'web' ? ({ overflowX: 'clip' } as object) : {}),
      }}>
      {hasStaged && (
        <View
          {...appear}
          style={{
            flexDirection: 'row',
            gap: 10,
            backgroundColor: colors.surface,
            borderRadius: radius.lg,
            borderWidth: 1,
            borderColor: colors.surfaceHigh,
            padding: 10,
            ...glassPanel,
          }}>
          {staged.length === 1 && !staged.every((s) => isVisualMedia(s.asset)) ? (
            <>
              {staged[0]!.preview ? (
                <Image source={{ uri: staged[0]!.preview }} style={{ width: 76, height: 76, borderRadius: 10, backgroundColor: colors.surfaceHigh }} contentFit="cover" />
              ) : (
                <View style={{ width: 76, height: 76, borderRadius: 10, backgroundColor: colors.surfaceHigh, alignItems: 'center', justifyContent: 'center' }}>
                  <Icon name="file" size={22} color={colors.amberText} />
                </View>
              )}
              <View style={{ flex: 1, minWidth: 0, gap: 4, justifyContent: 'center' }}>
                <T variant="labelLg" numberOfLines={1}>
                  {staged[0]!.asset.name}
                </T>
                <T variant="bodySm" color={colors.textMuted} numberOfLines={1}>
                  {bytesLabel(staged[0]!.asset.size ?? 0)} · {t('Write the caption in the message box')}
                </T>
              </View>
              <View style={{ justifyContent: 'flex-start', alignItems: 'flex-end' }}>
                <IconButton name="x" label={t('Cancel')} onPress={cancelStaged} size={30} iconSize={15} />
              </View>
            </>
          ) : (
            <View style={{ flex: 1, minWidth: 0, gap: 8 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <T variant="labelLg" numberOfLines={1} style={{ flex: 1 }}>
                  {staged.length === 1
                    ? staged[0]!.asset.name
                    : t('{n} items selected', { n: num(staged.length) })}
                </T>
                <T variant="bodySm" color={colors.textMuted} numberOfLines={1}>
                  {t('Write the caption in the message box')}
                </T>
                <IconButton name="x" label={t('Cancel')} onPress={cancelStaged} size={28} iconSize={15} />
              </View>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, alignItems: 'center' }}>
                {staged.map((item, idx) => (
                  <View key={`${item.asset.name}-${idx}`} style={{ position: 'relative', width: 72, height: 72, borderRadius: 10, overflow: 'hidden', backgroundColor: colors.surfaceHigh }}>
                    {item.preview ? (
                      <Image source={{ uri: item.preview }} style={{ width: '100%', height: '100%' }} contentFit="cover" />
                    ) : (
                      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
                        <Icon name="file" size={20} color={colors.amberText} />
                      </View>
                    )}
                    <Pressable
                      onPress={() => { filesUpload?.controller.abort(); removeStagedAt(idx); }}
                      accessibilityLabel={t('Remove')}
                      style={{
                        position: 'absolute',
                        top: 4,
                        end: 4,
                        width: 22,
                        height: 22,
                        borderRadius: 11,
                        backgroundColor: 'rgba(0,0,0,0.6)',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}>
                      <Icon name="x" size={13} color="#fff" />
                    </Pressable>
                  </View>
                ))}
                {staged.length < maxFiles && (
                  <Pressable
                    onPress={() => void pickMedia()}
                    accessibilityLabel={t('Add more photos')}
                    style={{
                      width: 72,
                      height: 72,
                      borderRadius: 10,
                      borderWidth: 1,
                      borderColor: colors.border,
                      backgroundColor: colors.surfaceHigh,
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 4,
                    }}>
                    <Icon name="plus" size={20} color={colors.amberText} />
                  </Pressable>
                )}
              </ScrollView>
            </View>
          )}
        </View>
      )}
      {progress !== null && (
        <View style={[{ flexDirection: 'row', alignItems: 'center', gap: 10 }, floating && { borderRadius: radius.lg, paddingHorizontal: 14, paddingVertical: 10 }, glassPanel]}>
          <T variant="bodySm" color={colors.textMuted} style={{ fontVariant: ['tabular-nums'] }}>
            {t('Uploading…')} {Math.round(progress * 100)}%
          </T>
          <IconButton name="x" label={t('Cancel sending')} onPress={() => filesUpload?.controller.abort()} size={32} />
          <View style={{ flex: 1, height: 6, borderRadius: 3, backgroundColor: colors.surfaceHigh, overflow: 'hidden' }}>
            <View style={{ width: `${Math.max(2, Math.round(progress * 100))}%`, height: '100%', backgroundColor: colors.amber }} />
          </View>
        </View>
      )}
      {emojiOpen && desktop && (
        // Floats over the messages instead of pushing them up. A fixed width: sized by its content, the
        // panel widened over several frames as the grid drew in, so the emoji seemed to grow (user report).
        <View {...appear} style={{ position: 'absolute', bottom: '100%', start: 24, zIndex: 20, marginBottom: 8, width: 380, maxWidth: '90%' }}>
          <EmojiPicker onPick={insertEmoji} onClose={() => setEmojiOpen(false)} maxHeight={300} onGif={editing ? undefined : sendGif} />
        </View>
      )}
      {link && (
        <LinkBar
          desktop={desktop}
          url={link.url}
          valid={text === link.source && /^https?:\/\/[^\s<>")]+$/i.test(link.url.trim())}
          onChange={(url) => setLink({ ...link, url })}
          onClose={() => {
            setLink(null);
            inputRef.current?.focus();
          }}
          onSubmit={() => {
            const label = text.slice(link.start, link.end).replaceAll(']', '］');
            onChange(text.slice(0, link.start) + '[' + label + '](' + link.url.trim() + ')' + text.slice(link.end));
            inputRef.current?.focus();
            setLink(null);
          }}
        />
      )}
      {!link && formatting && !voice.recording && !voiceClip && (
        <FormatBar desktop={desktop} onFormat={applyFormat} />
      )}
      {!formatting && mentionList.length > 0 && !voice.recording && !voiceClip && (
        <MentionList desktop={desktop} members={mentionList} active={mentionIndex} onHover={setMentionActive} onPick={pickMention} />
      )}
      {!!uploadError && <T variant="bodySm" color={colors.danger}>{uploadError}</T>}
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: desktop ? 10 : 6 }}>
        <View
          style={{
            flex: 1,
            backgroundColor: colors.surface,
            ...glassPanel,
            // Single-line Telegram uses pill-rounded ends (26px); multi-line caps corners at 20px so tall boxes never bulge into ovals.
            // A reply or edit strip on top makes the box two lines tall too.
            borderRadius: flat ? (tall ? 20 : 26) : desktop ? radius.lg : tall ? 18 : 24,
            borderWidth: boxBorder,
            borderColor: colors.border,
            minHeight: 52,
          }}>
          {strip}
          <View
            style={{
              flexDirection: 'row',
              // Icons stay on the bottom line while the text grows upward.
              alignItems: 'flex-end',
              // A recording or a ready clip fills the box edge to edge, with even space on both sides.
              paddingStart: desktop ? COMPOSER_PAD : voice.recording || voiceClip ? 6 : 5,
              paddingEnd: desktop ? COMPOSER_PAD : voice.recording || voiceClip ? 14 : 5,
              minHeight: 52 - boxBorder * 2,
            }}>
          {/* Every icon sits in a box as tall as one line of text, so it lines up with the text on
              the first line and stays on the bottom line as the message grows. */}
          {desktop && (
            <View style={lineBox}>
              {filesAllowed && (
                <Tooltip label={t('Upload file')} style={{ alignSelf: 'center' }}>
                  <View ref={attachRef} collapsable={false}>
                    <IconButton name="paperclip" label={t('Upload file')} onPress={openAttachMenu} disabled={uploading} size={44} rounded={controlRadius(COMPOSER_INNER_RADIUS)} color={attachMenu ? colors.amberText : colors.textMuted} />
                  </View>
                </Tooltip>
              )}
              <Tooltip label={t('Emoji')} style={{ alignSelf: 'center' }}>
                <IconButton name="smile" label={t('Emoji')} onPress={toggleEmoji} size={44} rounded={controlRadius(COMPOSER_INNER_RADIUS)} color={emojiOpen ? colors.amberText : colors.textMuted} />
              </Tooltip>
              {scheduledButton(44)}
            </View>
          )}
          {!desktop && !voice.recording && !voiceClip && (
            <View style={lineBox}>
              <IconButton name={emojiOpen ? 'type' : 'smile'} label={emojiOpen ? t('Keyboard') : t('Emoji')} onPress={toggleEmoji} size={42} rounded={controlRadius(COMPOSER_INNER_RADIUS)} color={emojiOpen ? colors.amberText : colors.textMuted} iconSize={22} />
            </View>
          )}
          {voice.recording && (
            // Stretched to the box's full height so the time and Cancel sit on its middle line (user report).
            <View style={{ flex: 1, alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, paddingHorizontal: 6 }}>
              {desktop && (
                <Tooltip label={t('Cancel recording')} style={{ alignSelf: 'center' }}>
                  <IconButton name="x" label={t('Cancel recording')} onPress={voice.cancel} size={36} iconSize={18} color={colors.danger} bg={colors.surfaceHigh} activeBg={colors.surfaceHighest} rounded={controlRadius(nestedRadius(COMPOSER_INNER_RADIUS, 4))} />
                </Tooltip>
              )}
              {desktop && (
                <Tooltip label={voice.paused ? t('Resume recording') : t('Pause recording')} style={{ alignSelf: 'center' }}>
                  <IconButton
                    name={voice.paused ? 'mic' : 'pause'}
                    label={voice.paused ? t('Resume recording') : t('Pause recording')}
                    onPress={voice.togglePause}
                    size={36}
                    iconSize={17}
                    color={voice.paused ? colors.danger : colors.text}
                    bg={colors.surfaceHigh}
                    activeBg={colors.surfaceHighest}
                    rounded={controlRadius(nestedRadius(COMPOSER_INNER_RADIUS, 4))}
                  />
                </Tooltip>
              )}
              <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: voice.paused ? colors.textMuted : colors.danger }} />
              <T variant="body" color={colors.text} style={{ fontVariant: ['tabular-nums'] }}>
                {`${Math.floor(voice.seconds / 60)}:${String(voice.seconds % 60).padStart(2, '0')}`}
              </T>
              {!desktop && locked ? (
                // Locked (phone): the hand is free, so the bar offers Cancel in its middle, like Telegram.
                <View style={{ flex: 1, alignItems: 'center' }}>
                  <Pressable
                    onPress={() => {
                      voice.cancel();
                      setLock(false);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={t('Cancel recording')}
                    hitSlop={8}
                    style={({ pressed }) => ({ paddingHorizontal: 12, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: pressed ? colors.surfaceHigh : 'transparent' })}>
                    <T variant="label" color={colors.amberText} style={{ letterSpacing: 0.6 }}>
                      {t('Cancel').toLocaleUpperCase()}
                    </T>
                  </Pressable>
                </View>
              ) : (
                <T variant="bodySm" color={colors.textMuted} numberOfLines={1} style={{ flex: 1 }}>
                  {voice.paused ? (desktop ? t('Paused — tap send to finish') : t('Paused')) : desktop ? t('Recording… tap send to finish') : t('Recording… slide up to lock')}
                </T>
              )}
            </View>
          )}
          {!!voiceClip && !voice.recording && (
            <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 50, paddingVertical: 4 }}>
              <IconButton name="trash-2" label={t('Delete recording')} onPress={() => setVoiceClip(null)} size={36} iconSize={18} rounded={controlRadius(COMPOSER_INNER_RADIUS)} color={colors.danger} />
              <View style={{ flex: 1, minWidth: 0 }}>
                {!!voiceUrl && <VoicePlayer url={voiceUrl} mine={false} waveform={voiceClip.waveform} duration={voiceClip.seconds} compact />}
              </View>
            </View>
          )}
          <View style={[{ flex: 1, alignSelf: 'stretch', justifyContent: 'flex-end' }, (voice.recording || !!voiceClip) && { display: 'none' }]}>
            <TextInput
              ref={inputRef}
              value={text}
              onChangeText={onChange}
              {...(Platform.OS === 'web' ? ({ dataSet: { composerInput: '1', more: inputMore } } as object) : {})}
              onScroll={(event: any) => {
                if (Platform.OS === 'web') return;
                nativeInputOffset.current = event.nativeEvent.contentOffset?.y ?? 0;
                moreFrom(nativeInputOffset.current, inputHeight, nativeInputContent.current);
              }}
              placeholder={hasStaged ? t('Add a caption…') : placeholder}
              placeholderTextColor={colors.textMuted}
              {...(side ? ({ dir: side } as object) : emptyInputDirection(text))}
              // Android browsers: tapping an underlined word opens Chrome's own suggestion popup,
              // which hides the keyboard while it is open (Flock Issues). Without the browser's
              // spellcheck the keyboard's own suggestion bar offers the corrections and stays up.
              spellCheck={!ANDROID_BROWSER}
              multiline
              numberOfLines={1}
              onContentSizeChange={(event) => {
                // Web sizes itself in the layout effect above: measuring here resizes the textarea,
                // which fires this event again and locks the page in a loop.
                if (Platform.OS === 'web') return;
                const content = event.nativeEvent.contentSize.height;
                const visible = Math.min(140, Math.max(50, content));
                nativeInputContent.current = content;
                setInputHeight(visible);
                moreFrom(nativeInputOffset.current, visible, content);
              }}
              onSelectionChange={(event) => {
                const { start, end } = event.nativeEvent.selection;
                selection.current = { start: Math.min(start, end), end: Math.max(start, end) };
                setFormatting(end !== start);
                setCaret(start === end ? end : null);
              }}
              onFocus={() => {
                setMentionClosed(false);
                if (formatBlur.current) clearTimeout(formatBlur.current);
                if (!desktop && emojiOpen) setEmojiOpen(false);
              }}
              onBlur={() => {
                if (formatBlur.current) clearTimeout(formatBlur.current);
                // The mention list closes with it, a moment later, so a tap on it still lands.
                formatBlur.current = setTimeout(() => {
                  setFormatting(false);
                  setMentionClosed(true);
                }, 250);
              }}
              onKeyPress={(e: any) => {
                if (Platform.OS !== 'web') return;
                const key = e.nativeEvent.key;
                // Telegram Desktop's shortcuts for the selected words.
                const mod = e.nativeEvent.ctrlKey || e.nativeEvent.metaKey;
                const lower = typeof key === 'string' ? key.toLowerCase() : '';
                const shortcut = !mod
                  ? null
                  : !e.nativeEvent.shiftKey
                    ? lower === 'b' ? '**' : lower === 'i' ? '__' : null
                    : lower === 'x' ? '~~' : lower === 'p' ? '||' : lower === 'm' ? '`' : null;
                if (shortcut) {
                  e.preventDefault();
                  applyFormat(shortcut);
                  return;
                }
                if (mentionList.length) {
                  if (key === 'ArrowDown' || key === 'ArrowUp') {
                    e.preventDefault();
                    const n = mentionList.length;
                    setMentionActive((mentionIndex + (key === 'ArrowDown' ? 1 : n - 1)) % n);
                    return;
                  }
                  if ((key === 'Enter' && !e.nativeEvent.shiftKey) || key === 'Tab') {
                    e.preventDefault();
                    pickMention(mentionList[mentionIndex]!.username);
                    return;
                  }
                  if (key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation?.();
                    setMentionClosed(true);
                    return;
                  }
                }
                // Touch keyboards: Enter is a new line, the send button sends (like Telegram).
                if (key === 'Enter' && !e.nativeEvent.shiftKey && !touchKeyboard()) {
                  e.preventDefault();
                  send();
                } else if (key === 'ArrowUp' && !text && !editing && !hasStaged && onEditLast) {
                  e.preventDefault();
                  onEditLast();
                }
              }}
              style={[
                {
                  color: colors.text,
                  fontFamily: fonts.regular,
                  fontSize: 16,
                  lineHeight: 22,
                  paddingVertical: 14,
                  paddingHorizontal: desktop ? 8 : 4,
                  maxHeight: 140,
                  height: text ? inputHeight : 50,
                  textAlignVertical: 'center',
                },
                side && ({ direction: side, textAlign: side === 'rtl' ? 'right' : 'left' } as object),
                noOutline,
                persianFont(text || placeholder, { fontFamily: fonts.regular }),
              ]}
            />
            {/* Phones (native): the same fades, drawn over the text in the box's own color. */}
            {Platform.OS !== 'web' && (inputMore === 'top' || inputMore === 'both') && (
              <LinearGradient pointerEvents="none" colors={[colors.surface, clear(colors.surface)]} style={{ position: 'absolute', top: 0, start: 0, end: 0, height: 22 }} />
            )}
            {Platform.OS !== 'web' && (inputMore === 'bottom' || inputMore === 'both') && (
              <LinearGradient pointerEvents="none" colors={[clear(colors.surface), colors.surface]} style={{ position: 'absolute', bottom: 0, start: 0, end: 0, height: 22 }} />
            )}
          </View>
          {!desktop && filesAllowed && !voice.recording && !voiceClip && (
            <View style={lineBox}>
              {scheduledButton(42, 21)}
              <View ref={attachRef} collapsable={false}>
                <IconButton name="paperclip" label={t('Upload file')} onPress={openAttachMenu} disabled={uploading} size={42} rounded={controlRadius(COMPOSER_INNER_RADIUS)} color={attachMenu ? colors.amberText : colors.textMuted} iconSize={21} />
              </View>
            </View>
          )}
          {desktop && (
            <View style={lineBox}>
            <Tooltip label={voice.recording ? t('Send voice message') : showMic ? t('Record a voice message') : editing ? t('Save changes') : t('Send')} style={{ alignSelf: 'center' }}>
            {/* Recording on desktop too: the same breathing halo as on phones, with theme-matched button shape. */}
            {voice.recording && <RecordHalo level={voice.level} paused={voice.paused} size={44} reach={0.4} corner={flat ? 22 : COMPOSER_INNER_RADIUS} />}
            <View ref={sendRef} collapsable={false}>
            <Pressable
              onPress={mainAction}
              onLongPress={canSchedule ? openSendMenu : undefined}
              {...(Platform.OS === 'web'
                ? ({
                    onContextMenu: (e: any) => {
                      if (!canSchedule) return;
                      e.preventDefault?.();
                      openSendMenu();
                    },
                  } as object)
                : {})}
              disabled={!mainEnabled}
              accessibilityLabel={voice.recording ? t('Send voice message') : showMic ? t('Record a voice message') : editing ? t('Save changes') : t('Send')}
              style={{
                width: 44,
                height: 44,
                borderRadius: flat ? radius.pill : COMPOSER_INNER_RADIUS,
                backgroundColor: mainEnabled ? colors.amber : colors.surfaceHigh,
                alignItems: 'center',
                justifyContent: 'center',
                ...material(mainEnabled ? 'tint' : 'lens'),
              }}>
              {savingEdit ? <ActivityIndicator color={colors.onAmber} size="small" /> : <Icon name={mainIcon} size={18} color={mainEnabled ? colors.onAmber : colors.textMuted} />}
            </Pressable>
            </View>
            </Tooltip>
            </View>
          )}
          </View>
        </View>
        {!desktop && (
          <View ref={sendRef} collapsable={false}>
          {/* Holding the mic: a lock waits above it (slide up to keep recording hands-free). Once
              locked, a pause button takes its place (user request, like Telegram). */}
          {voice.recording && (
            <View pointerEvents="box-none" style={{ position: 'absolute', bottom: 52 + 26, start: 6, alignItems: 'center', zIndex: 2 }}>
              {locked ? (
                <Pressable
                  onPress={voice.togglePause}
                  accessibilityRole="button"
                  accessibilityLabel={voice.paused ? t('Resume recording') : t('Pause recording')}
                  style={({ pressed }) => ({
                    width: 40,
                    height: 40,
                    borderRadius: 20,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: pressed ? colors.surfaceHighest : colors.surfaceHigh,
                    borderWidth: 1,
                    borderColor: colors.hairline,
                  })}>
                  <Icon name={voice.paused ? 'mic' : 'pause'} size={18} color={voice.paused ? colors.danger : colors.text} />
                </Pressable>
              ) : (
                <View
                  pointerEvents="none"
                  style={{ width: 40, paddingVertical: 10, gap: 4, borderRadius: 20, alignItems: 'center', backgroundColor: colors.surfaceHigh, borderWidth: 1, borderColor: colors.hairline }}>
                  <Icon name="lock" size={17} color={colors.text} />
                  <Icon name="chevron-up" size={16} color={colors.textMuted} />
                </View>
              )}
            </View>
          )}
          {/* The button keeps its size while recording; a halo behind it breathes with the voice (user request). */}
          {voice.recording && <RecordHalo level={voice.level} paused={voice.paused} corner={flat ? undefined : radius.lg} />}
          <Pressable
            onPress={mainAction}
            onPressIn={showMic ? (event: any) => void startHold(event) : undefined}
            onPressOut={showMic || voice.recording ? endHold : undefined}
            // A long touch fires the browser's context menu, which would end the press (and the
            // recording) after half a second; handling the long press keeps it going. A finger that
            // drifts a little mustn't cancel it either.
            onLongPress={showMic || voice.recording ? () => {} : canSchedule ? openSendMenu : undefined}
            delayLongPress={300}
            cancelable={!(showMic || voice.recording)}
            {...(Platform.OS === 'web' ? ({ onContextMenu: (e: any) => e.preventDefault?.() } as object) : {})}
            disabled={!mainEnabled}
            accessibilityLabel={voice.recording ? t('Send voice message') : showMic ? t('Record a voice message') : editing ? t('Save changes') : t('Send')}
            style={({ pressed }) => ({
              width: 52,
              height: 52,
              borderRadius: flat ? 26 : radius.lg,
              backgroundColor: colors.amber,
              opacity: mainEnabled ? 1 : 0.55,
              alignItems: 'center',
              justifyContent: 'center',
              transform: [{ scale: pressed && !voice.recording ? 0.94 : 1 }],
              shadowColor: colors.amber,
              shadowOpacity: mainEnabled && !flat ? 0.4 : 0,
              shadowRadius: 12,
              ...(mainEnabled ? material('tint') : {}),
              // No text selection, callout menu or scrolling from a held finger.
              ...(Platform.OS === 'web' ? ({ userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none', touchAction: 'none' } as object) : {}),
            })}>
            {savingEdit ? <ActivityIndicator color={colors.onAmber} /> : <Icon name={mainIcon} size={22} color={colors.onAmber} />}
          </Pressable>
          </View>
        )}
      </View>
      <ContextMenu point={sendMenu} onClose={() => setSendMenu(null)} items={[{ icon: 'calendar', label: t('Schedule message'), onPress: () => setScheduling(true) }]} />
      {scheduling && <ScheduleDialog onPick={(sendAt) => void schedule(sendAt)} onClose={() => setScheduling(false)} />}
      {scheduledOpen && (
        <ScheduledList
          conversationId={conversation.id}
          list={scheduled}
          onClose={() => setScheduledOpen(false)}
          onEdit={text.trim() || editing ? undefined : (body) => { setText(body); inputRef.current?.focus(); }}
        />
      )}
      <ContextMenu
        point={attachMenu}
        onClose={() => setAttachMenu(null)}
        items={[
          ...(cameraOffered() ? [{ icon: 'camera' as const, label: t('Take photo'), onPress: () => void takePhoto() }] : []),
          { icon: 'image', label: t('Photo or video'), onPress: () => void pickMedia() },
          { icon: 'file', label: t('File'), onPress: () => void pickFile() },
        ]}
      />
      {emojiOpen && !desktop && (
        // Sits where the keyboard was.
        <View {...appear}>
          <EmojiPicker onPick={insertEmoji} onClose={() => setEmojiOpen(false)} maxHeight={windowHeight < 500 ? 200 : 280} style={{ maxWidth: '100%' }} onGif={editing ? undefined : sendGif} />
        </View>
      )}
    </View>
  );
}
