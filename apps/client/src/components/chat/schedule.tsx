// Sending later (Flock Issues), like Telegram's: a box with three wheels (day, hour, minute), and the list of
// what is waiting in this chat.
import { useEffect, useLayoutEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Modal, Platform, ScrollView, View } from 'react-native';
import { Pressable } from '@/components/pressable';

import { api } from '@/lib/api';
import { clock, dayAndTime } from '@/lib/format';
import { locale, num, t } from '@/lib/i18n';
import { loadScheduled, type ScheduledMessage } from '@/lib/scheduled';
import { colors, floatSurface, hoverFill, noRing, radius } from '@/theme';
import { ContextMenu } from '../context-menu';
import { Button, contentDirection, Icon, IconButton, T } from '../ui';

const ROW = 40;
const ROWS = 5;
const DAYS = 365;
const DAY_MS = 86_400_000;
/** Rows further than this from the middle stay empty: a year of dates is slow to write out on a phone. */
const DRAWN = 14;

function Wheel({ label, count, value, text, onChange, grow }: { label: string; count: number; value: number; text: (index: number) => string; onChange: (index: number) => void; grow: number }) {
  const list = useRef<ComponentRef<typeof ScrollView>>(null);
  const at = useRef(value);
  const go = (index: number, animated = true) => list.current?.scrollTo({ y: Math.max(0, Math.min(count - 1, index)) * ROW, animated });
  useLayoutEffect(() => {
    list.current?.scrollTo({ y: at.current * ROW, animated: false });
  }, []);
  // A mouse can't drag a scrolling list by itself (Flock Issues); fingers and the wheel already move it.
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const node = list.current?.getScrollableNode() as HTMLElement | undefined;
    if (!node) return;
    let drag: { y: number; top: number; moved: boolean; speed: number; lastY: number; lastAt: number } | null = null;
    let swallowClick = false;
    let settle: ReturnType<typeof setTimeout> | undefined;
    const down = (e: PointerEvent) => {
      swallowClick = false;
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      clearTimeout(settle);
      drag = { y: e.clientY, top: node.scrollTop, moved: false, speed: 0, lastY: e.clientY, lastAt: e.timeStamp };
    };
    const move = (e: PointerEvent) => {
      if (!drag) return;
      if (!drag.moved && Math.abs(e.clientY - drag.y) < 4) return;
      if (!drag.moved) {
        drag.moved = true;
        // Snapping would pull every step back to a row.
        node.style.scrollSnapType = 'none';
        document.body.style.cursor = 'grabbing';
      }
      e.preventDefault();
      const passed = e.timeStamp - drag.lastAt;
      if (passed > 0) drag.speed = (drag.lastY - e.clientY) / passed;
      drag.lastY = e.clientY;
      drag.lastAt = e.timeStamp;
      node.scrollTop = drag.top + drag.y - e.clientY;
    };
    const up = (e: PointerEvent) => {
      const done = drag;
      drag = null;
      if (!done?.moved) return;
      swallowClick = true;
      document.body.style.cursor = '';
      // Let go while moving, it runs on a little, then rests on a row.
      const run = e.timeStamp - done.lastAt < 60 ? done.speed * 160 : 0;
      // Through the list: react-native-web puts its own scrollTo on the node.
      list.current?.scrollTo({ y: Math.round((node.scrollTop + run) / ROW) * ROW, animated: true });
      settle = setTimeout(() => (node.style.scrollSnapType = 'y mandatory'), 500);
    };
    // The row the drag began on isn't chosen when it ends.
    const click = (e: MouseEvent) => {
      if (!swallowClick) return;
      swallowClick = false;
      e.preventDefault();
      e.stopPropagation();
    };
    node.addEventListener('pointerdown', down);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    node.addEventListener('click', click, true);
    return () => {
      clearTimeout(settle);
      document.body.style.cursor = '';
      node.removeEventListener('pointerdown', down);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      node.removeEventListener('click', click, true);
    };
  }, []);
  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ text: text(value), min: 0, max: count - 1, now: value }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(e) => go(at.current + (e.nativeEvent.actionName === 'increment' ? 1 : -1))}
      {...(Platform.OS === 'web'
        ? ({
            tabIndex: 0,
            onKeyDown: (e: any) => {
              const by = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
              if (!by) return;
              e.preventDefault();
              go(at.current + by, false);
            },
          } as object)
        : {})}
      style={{ flexGrow: grow, flexBasis: 0, height: ROW * ROWS, borderRadius: radius.md }}>
      <ScrollView
        ref={list}
        showsVerticalScrollIndicator={false}
        snapToInterval={ROW}
        decelerationRate="fast"
        scrollEventThrottle={16}
        nestedScrollEnabled
        onLayout={() => go(at.current, false)}
        onScroll={(e) => {
          const index = Math.max(0, Math.min(count - 1, Math.round(e.nativeEvent.contentOffset.y / ROW)));
          if (index === at.current) return;
          at.current = index;
          onChange(index);
        }}
        style={Platform.OS === 'web' ? ({ scrollSnapType: 'y mandatory', overscrollBehavior: 'contain', cursor: 'grab', userSelect: 'none' } as object) : undefined}
        contentContainerStyle={{ paddingVertical: ROW * ((ROWS - 1) / 2) }}>
        {Array.from({ length: count }, (_, i) => {
          const away = Math.abs(i - value);
          return (
            <Pressable
              key={i}
              accessible={false}
              tabIndex={-1}
              onPress={() => go(i)}
              style={[{ height: ROW, alignItems: 'center', justifyContent: 'center' }, Platform.OS === 'web' && ({ scrollSnapAlign: 'center' } as object)]}>
              {away <= DRAWN && (
                <T variant={away ? 'body' : 'labelLg'} numberOfLines={1} color={away ? colors.textMuted : colors.text} style={{ opacity: away > 1 ? 0.55 : 1, fontSize: 16, fontVariant: ['tabular-nums'] }}>
                  {text(i)}
                </T>
              )}
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

const two = (n: number) => (n < 10 ? num(0) : '') + num(n);

/** The window both boxes share. */
function Box({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <Modal transparent animationType="fade" visible onRequestClose={onClose} statusBarTranslucent>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 20 }}>
        <Pressable onPress={onClose} accessibilityLabel={t('Close')} style={{ ...noRing, position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: colors.scrim }} />
        <View style={{ width: '100%', maxWidth: 420, maxHeight: '86%', ...floatSurface(), overflow: 'hidden' }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 18, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: colors.hairline }}>
            <Icon name="calendar" size={18} color={colors.amberText} />
            <T variant="labelLg" style={{ flex: 1, fontSize: 15 }}>
              {title}
            </T>
            <IconButton name="x" label={t('Close')} onPress={onClose} size={32} iconSize={16} />
          </View>
          {children}
        </View>
      </View>
    </Modal>
  );
}

/** Picks a day and a time; `initial` is the one a waiting message has now. */
export function ScheduleDialog({ initial, onPick, onClose }: { initial?: number; onPick: (sendAt: number) => void; onClose: () => void }) {
  const [start] = useState(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    // It opens on the present time (Flock Issues), unless there is a time already.
    const first = new Date(initial && initial > Date.now() ? initial : Date.now());
    const midnight = new Date(first);
    midnight.setHours(0, 0, 0, 0);
    return { today: today.getTime(), day: Math.round((midnight.getTime() - today.getTime()) / DAY_MS), hour: first.getHours(), minute: first.getMinutes() };
  });
  const [day, setDay] = useState(start.day);
  const [hour, setHour] = useState(start.hour);
  const [minute, setMinute] = useState(start.minute);
  // Through the calendar, not by adding milliseconds: a day is an hour shorter or longer twice a year in places.
  const dateOf = (index: number) => {
    const d = new Date(start.today);
    d.setDate(d.getDate() + index);
    return d;
  };
  const picked = dateOf(day);
  picked.setHours(hour, minute, 0, 0);
  const sendAt = picked.getTime();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, []);
  const past = sendAt <= now;
  const dayText = (i: number) => (i === 0 ? t('Today') : i === 1 ? t('Tomorrow') : dateOf(i).toLocaleDateString(locale(), { weekday: 'short', month: 'short', day: 'numeric' }));
  return (
    <Box title={t('Schedule message')} onClose={onClose}>
      <View style={{ padding: 18, gap: 18 }}>
        {/* Hours stand before minutes in every language, as on a clock. */}
        <View style={{ flexDirection: 'row', direction: 'ltr', gap: 4 }}>
          <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, top: ROW * ((ROWS - 1) / 2), height: ROW, borderRadius: radius.md, backgroundColor: colors.surfaceHigh }} />
          <Wheel label={t('Day')} count={DAYS} value={day} text={dayText} onChange={setDay} grow={2.4} />
          <Wheel label={t('Hour')} count={24} value={hour} text={two} onChange={setHour} grow={1} />
          <Wheel label={t('Minute')} count={60} value={minute} text={two} onChange={setMinute} grow={1} />
        </View>
        <Button title={past ? t('Pick a later time') : t('Send {when}', { when: dayAndTime(sendAt) })} disabled={past} onPress={() => onPick(sendAt)} />
      </View>
    </Box>
  );
}

/** What is waiting in this chat: a tap on one sends it now, moves it, takes its text back or deletes it. */
export function ScheduledList({ conversationId, list, onClose, onEdit }: { conversationId: string; list: ScheduledMessage[]; onClose: () => void; /** Puts its text back in the message box; absent while that has something in it. */ onEdit?: (body: string) => void }) {
  const [menu, setMenu] = useState<{ message: ScheduledMessage; x: number; y: number } | null>(null);
  const [moving, setMoving] = useState<ScheduledMessage | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!list.length) onClose();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the last one is gone
  }, [list.length]);
  const run = (work: Promise<unknown>) => {
    setError('');
    work.then(() => loadScheduled(conversationId)).catch((e) => setError(e instanceof Error ? e.message : t('Something went wrong')));
  };
  if (moving)
    return (
      <ScheduleDialog
        initial={moving.sendAt}
        onClose={() => setMoving(null)}
        onPick={(sendAt) => {
          run(api.moveScheduled(moving.id, sendAt));
          setMoving(null);
        }}
      />
    );
  return (
    <Box title={t('Scheduled messages')} onClose={onClose}>
      <ScrollView contentContainerStyle={{ padding: 10, gap: 4 }}>
        {list.map((m) => (
          <Pressable
            key={m.id}
            accessibilityRole="button"
            accessibilityLabel={`${m.body}, ${dayAndTime(m.sendAt)}`}
            onPress={(e: any) => setMenu({ message: m, x: e?.nativeEvent?.pageX ?? 40, y: e?.nativeEvent?.pageY ?? 200 })}
            style={({ hovered, pressed }: any) => ({ padding: 12, gap: 4, borderRadius: radius.lg, backgroundColor: hoverFill({ pressed, hovered }) })}>
            <T variant="body" numberOfLines={3} {...contentDirection(m.body)}>
              {m.body}
            </T>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Icon name={m.failed ? 'alert-circle' : 'clock'} size={13} color={m.failed ? colors.danger : colors.textMuted} />
              <T variant="bodySm" color={m.failed ? colors.danger : colors.textMuted}>
                {m.failed ? t('Couldn’t be sent at {time}', { time: clock(m.sendAt) }) : dayAndTime(m.sendAt)}
              </T>
            </View>
          </Pressable>
        ))}
        {!!error && (
          <T variant="bodySm" color={colors.danger} style={{ paddingHorizontal: 12, paddingVertical: 6 }}>
            {error}
          </T>
        )}
      </ScrollView>
      <ContextMenu
        point={menu}
        onClose={() => setMenu(null)}
        items={
          menu
            ? [
                { icon: 'send', label: t('Send now'), onPress: () => run(api.sendScheduled(menu.message.id)) },
                { icon: 'calendar', label: t('Change the time'), onPress: () => setMoving(menu.message) },
                ...(onEdit
                  ? [
                      {
                        icon: 'edit-2' as const,
                        label: t('Edit'),
                        onPress: () => {
                          const { id, body } = menu.message;
                          run(
                            api.removeScheduled(id).then(() => {
                              onEdit(body);
                              onClose();
                            }),
                          );
                        },
                      },
                    ]
                  : []),
                { icon: 'trash-2', label: t('Delete'), danger: true, onPress: () => run(api.removeScheduled(menu.message.id)) },
              ]
            : []
        }
      />
    </Box>
  );
}
