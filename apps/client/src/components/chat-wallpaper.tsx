import { StyleSheet, View } from 'react-native';
import Svg, { Circle, Defs, G, Path, Pattern, Rect } from 'react-native-svg';

import { chatSkin, colors } from '@/theme';

// One tile of Telegram's doodle wallpaper. The doodles are drawn, not shipped as an image: a faint
// ink token over the conversation color, tiled by the SVG itself, so it costs one bitmap and no new
// dependency. Flock's own theme has no wallpaper and this renders nothing there.
const TILE = 168;

/**
 * The pattern behind the messages, sitting still while the thread scrolls over it. Pointer
 * events pass straight through, and a theme without a wallpaper shows the plain `chat` color.
 */
export function ChatWallpaper() {
  if (chatSkin().wallpaper !== 'doodles') return null;
  const ink = colors.chatInk;
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: colors.chat }]}>
      <Svg width="100%" height="100%">
        <Defs>
          <Pattern id="flock-doodles" width={TILE} height={TILE} patternUnits="userSpaceOnUse">
            <G fill="none" stroke={ink} strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round">
              {/* paper plane */}
              <G transform="translate(22 26) rotate(-10)">
                <Path d="M0 7 L24 0 L17 21 L11 13 Z" />
                <Path d="M24 0 L11 13" />
              </G>
              {/* heart */}
              <Path
                transform="translate(112 24) rotate(8) scale(0.9)"
                d="M10 17 C10 17 0 11 0 5 C0 2 2.2 0 4.6 0 C6.6 0 8.4 1.2 10 3.4 C11.6 1.2 13.4 0 15.4 0 C17.8 0 20 2 20 5 C20 11 10 17 10 17 Z"
              />
              {/* star */}
              <Path
                transform="translate(62 76) rotate(-8)"
                d="M9 0 L11.4 5.6 L17.5 6.2 L12.8 10.3 L14.2 16.2 L9 13.1 L3.8 16.2 L5.2 10.3 L0.5 6.2 L6.6 5.6 Z"
              />
              {/* smiley */}
              <G transform="translate(30 118)">
                <Circle r={8} />
                <Circle cx={-3} cy={-2} r={0.9} fill={ink} stroke="none" />
                <Circle cx={3} cy={-2} r={0.9} fill={ink} stroke="none" />
                <Path d="M-4 2 C-2 5 2 5 4 2" />
              </G>
              {/* music note */}
              <G transform="translate(128 100)">
                <Path d="M6 0 L6 13" />
                <Path d="M6 0 C10 1 12 3 12 7" />
                <Circle cx={3} cy={14} r={3} />
              </G>
              {/* asterisk flower */}
              <G transform="translate(88 144)">
                <Path d="M0 -7 L0 7 M-6 -3.5 L6 3.5 M-6 3.5 L6 -3.5" />
              </G>
              <Circle cx={150} cy={64} r={3} />
              <Circle cx={52} cy={152} r={2} />
            </G>
          </Pattern>
        </Defs>
        <Rect width="100%" height="100%" fill="url(#flock-doodles)" />
      </Svg>
    </View>
  );
}
