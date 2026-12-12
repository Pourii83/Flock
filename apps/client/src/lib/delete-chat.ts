// Delete chat (Flock Issues), as Telegram has it: a direct chat goes for me, or with the box ticked
// (off by default) for the other person too; Saved Messages is emptied; a group or channel is left,
// and its owner may tick the box to delete it for every member.
import { router } from 'expo-router';

import { api } from './api';
import { confirm, confirmWithOption } from './confirm';
import { t } from './i18n';
import { chatStore } from '@/state/chat-store';
import type { Conversation } from './types';

/** Asks, then deletes. Resolves true when the chat is gone (the open thread is closed too). */
export async function deleteChat(c: Conversation): Promise<boolean> {
  const title = t('Delete chat');
  let everyone = false;
  if (c.isSaved) {
    if (!(await confirm(title, t('Everything in Saved Messages will be deleted. This can’t be undone.'), t('Delete'), t('Cancel')))) return false;
  } else if (c.type === 'direct') {
    const answer = await confirmWithOption(
      title,
      t('Delete your chat with {name}? This can’t be undone.', { name: c.name }),
      t('Delete'),
      t('Cancel'),
      { label: t('Also delete for {name}', { name: c.name }) },
    );
    if (!answer) return false;
    everyone = answer.checked;
  } else {
    const channel = c.type === 'channel';
    const message = channel ? t('You will leave this channel and it will leave your list.') : t('You will leave this group and it will leave your list.');
    if (c.myRole === 'owner') {
      const answer = await confirmWithOption(title, message, t('Delete'), t('Cancel'), { label: t('Delete for all members') });
      if (!answer) return false;
      everyone = answer.checked;
    } else if (!(await confirm(title, message, t('Delete'), t('Cancel')))) return false;
  }
  await api.deleteConversation(c.id, everyone);
  const open = chatStore.openConversationId === c.id;
  chatStore.dropConversation(c.id);
  if (open) router.replace('/');
  return true;
}
