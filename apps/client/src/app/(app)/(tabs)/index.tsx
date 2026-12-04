import { router, useLocalSearchParams } from 'expo-router';
import { SidebarPane } from '@/components/sidebar-pane';
import { useEffect, useState } from 'react';
import { Platform, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ChatList } from '@/components/chat-list';
import { ChatThread } from '@/components/chat-thread';
import { ContactPanel } from '@/components/contact-panel';
import { EmptyStage } from '@/components/empty-state';
import { useIsWide, useShowDetailsPanel } from '@/hooks/use-layout';
import { requestScrollToBottom } from '@/lib/jump';
import { useChat } from '@/state/chat-store';
import { colors, floatingPane } from '@/theme';
import { t } from '@/lib/i18n';

export default function ChatsScreen() {
  const wide = useIsWide();
  const roomForPanel = useShowDetailsPanel();
  const { c: selectedId, open } = useLocalSearchParams<{ c?: string; open?: string }>();
  // A tapped notification opened the app on "/?open=<chat>": go to that chat.
  useEffect(() => {
    if (!open) return;
    if (wide) router.setParams({ c: open, open: undefined });
    else {
      router.setParams({ open: undefined });
      router.push(`/chat/${open}`);
    }
  }, [open, wide]);
  const [detailsOpen, setDetailsOpen] = useState(true);
  const conversations = useChat((s) => s.conversations);

  // Drop a stale selection (e.g. after signing in as someone else).
  const loaded = useChat((s) => s.loaded);
  useEffect(() => {
    if (wide && loaded && selectedId && !conversations.some((c) => c.id === selectedId)) router.setParams({ c: undefined });
  }, [wide, loaded, selectedId, conversations]);

  // Desktop/web: Escape closes the currently open chat (unless a modal, menu, search, or selection handled it first).
  useEffect(() => {
    if (Platform.OS !== 'web' || !wide || !selectedId || typeof window === 'undefined') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (typeof document !== 'undefined' && document.querySelector('[aria-modal="true"]')) return;
      router.setParams({ c: undefined });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [wide, selectedId]);

  const newChat = () => router.push('/new-chat');

  if (!wide) {
    return (
      <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.canvas }}>
        <ChatList variant="mobile" onOpen={(c) => router.push(`/chat/${c.id}`)} onNewChat={newChat} />
      </SafeAreaView>
    );
  }

  const selected = selectedId && conversations.some((c) => c.id === selectedId) ? selectedId : undefined;

  return (
    <View style={{ flex: 1, backgroundColor: colors.canvas }}>
      <View style={{ flex: 1, flexDirection: 'row' }}>
        <SidebarPane>
          <ChatList
            variant="desktop"
            selectedId={selected}
            onOpen={(c) => {
              if (c.id === selected) requestScrollToBottom(c.id);
              else router.setParams({ c: c.id });
            }}
            onNewChat={newChat}
          />
        </SidebarPane>
        {selected ? (
          <>
            <View style={[{ flex: 1 }, floatingPane(undefined, true)]}>
              <ChatThread
                key={selected}
                conversationId={selected}
                variant="desktop"
                detailsOpen={detailsOpen && roomForPanel}
                onToggleDetails={roomForPanel ? () => setDetailsOpen((v) => !v) : undefined}
              />
            </View>
            {roomForPanel && detailsOpen && <ContactPanel conversationId={selected} onClose={() => setDetailsOpen(false)} />}
          </>
        ) : (
          <EmptyStage
            onNewChat={newChat}
            secondary={{ label: t('Find people'), icon: 'users', onPress: () => router.navigate('/contacts') }}
          />
        )}
      </View>
    </View>
  );
}
