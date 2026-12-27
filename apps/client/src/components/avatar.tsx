import { Image } from 'expo-image';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { getApiUrl } from '@/lib/config';
import { initials } from '@/lib/format';
import type { Conversation, User } from '@/lib/types';
import { colors, fonts, getThemeMode, initialsSkin } from '@/theme';
import { Icon, T } from './ui';

export function Avatar({
  user,
  size = 48,
  showPresence = true,
  ring,
  ringBg = colors.canvas,
  style,
}: {
  user: (Pick<User, 'displayName' | 'avatarColor' | 'online'> & { avatarUrl?: string | null }) | null | undefined;
  size?: number;
  showPresence?: boolean;
  ring?: string;
  ringBg?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const skin = initialsSkin(user?.avatarColor ?? colors.textMuted);
  const dot = Math.max(10, Math.round(size * 0.24));
  const inner = user?.avatarUrl ? (
    <Image
      source={{ uri: `${getApiUrl()}${user.avatarUrl}` }}
      style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: colors.surfaceHigh }}
      contentFit="cover"
      transition={150}
      accessibilityLabel={user.displayName}
    />
  ) : (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: skin.fill,
        borderWidth: 1,
        borderColor: skin.edge,
        alignItems: 'center',
        justifyContent: 'center',
      }}>
      <T style={{ fontFamily: fonts.semibold, fontSize: size * 0.36, lineHeight: size * 0.44, color: skin.ink }}>
        {initials(user?.displayName ?? '?')}
      </T>
    </View>
  );
  return (
    <View style={[{ width: ring ? size + 8 : size, height: ring ? size + 8 : size, alignItems: 'center', justifyContent: 'center' }, style]}>
      {inner}
      {ring && (
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: size + 8,
            height: size + 8,
            borderRadius: (size + 8) / 2,
            borderWidth: 2,
            borderColor: ring,
          }}
        />
      )}
      {showPresence && user?.online && (
        <View
          style={{
            position: 'absolute',
            end: ring ? 2 : -1,
            bottom: ring ? 2 : -1,
            width: dot,
            height: dot,
            borderRadius: dot / 2,
            backgroundColor: colors.online,
            borderWidth: 2,
            borderColor: ringBg,
          }}
        />
      )}
    </View>
  );
}

/** The "Saved Messages" self-conversation. */
export const isSavedConversation = (c: Conversation): boolean => !!c.isSaved;

export function SavedAvatar({ size = 48 }: { size?: number }) {
  // By day a solid pastel, like the initials' circles: the tint alone vanished on a light page.
  const fill = getThemeMode() === 'light' ? initialsSkin(colors.amber).fill : colors.amberTint;
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: fill, alignItems: 'center', justifyContent: 'center' }}>
      <Icon name="bookmark" size={size * 0.42} color={colors.amberText} />
    </View>
  );
}

const GROUP_COLORS = ['#FFB84D', '#4EDEA3', '#7C9CFF', '#FF8A80', '#C792EA', '#64D2FF', '#F5C26B', '#9AE6B4'];

/** A stable accent per group name, so the same group always gets the same colour. */
const groupColor = (name: string) => {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0;
  return GROUP_COLORS[hash % GROUP_COLORS.length]!;
};

/** A monochrome hand-held megaphone (bell, mouthpiece and grip), the channel marker (Feather has none). */
export function MegaphoneIcon({ size = 16, color = colors.text }: { size?: number; color?: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M3 9.5h3L17 4.5v14L6 13.5H3z M20 3.5v16 M8.5 14.4l1.1 5.6h2.4l-.8-4.5"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

/** Avatar for a conversation: the peer for DMs; for groups and channels the photo or the name's first letter, plus a small type marker. */
export function ConversationAvatar({
  conversation,
  meId,
  size = 48,
  ringBg,
  kindBadge = true,
}: {
  conversation: Conversation;
  meId: string | undefined;
  size?: number;
  ringBg?: string;
  /** The group/channel mark at the corner; off where another button sits on that corner. */
  kindBadge?: boolean;
}) {
  if (isSavedConversation(conversation)) return <SavedAvatar size={size} />;
  const others = conversation.members.filter((m) => m.id !== meId);
  if (conversation.type === 'direct') return <Avatar user={others[0]} size={size} ringBg={ringBg} />;

  const channel = conversation.type === 'channel';
  const name = conversation.name || (channel ? '#' : '?');
  const skin = initialsSkin(groupColor(name));
  const badge = Math.max(16, Math.round(size * 0.36));
  const face = conversation.avatarUrl ? (
    <Image
      source={{ uri: `${getApiUrl()}${conversation.avatarUrl}` }}
      style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: colors.surfaceHigh }}
      contentFit="cover"
      transition={150}
      accessibilityLabel={conversation.name}
    />
  ) : (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: skin.fill,
        borderWidth: 1,
        borderColor: skin.edge,
        alignItems: 'center',
        justifyContent: 'center',
      }}>
      <T style={{ fontFamily: fonts.semibold, fontSize: size * 0.36, lineHeight: size * 0.44, color: skin.ink }}>{initials(name).slice(0, 1)}</T>
    </View>
  );
  return (
    <View style={{ width: size, height: size }}>
      {face}
      {kindBadge && (
        <View
          style={{
            position: 'absolute',
            end: -2,
            bottom: -2,
            width: badge,
            height: badge,
            borderRadius: badge / 2,
            backgroundColor: colors.surfaceHigh,
            borderWidth: 2,
            borderColor: ringBg ?? colors.canvas,
            alignItems: 'center',
            justifyContent: 'center',
          }}>
          {channel ? <MegaphoneIcon size={badge * 0.58} color={colors.amberText} /> : <Icon name="users" size={badge * 0.58} color={colors.amberText} />}
        </View>
      )}
    </View>
  );
}
