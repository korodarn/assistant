export type MessageSender = 'user' | 'assistant' | 'system';

export interface Conversation {
  id: string;
  roleId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
}

export interface Message {
  id: string;
  conversationId: string;
  sender: MessageSender;
  content: string;
  audioUrl: string | null;
  isEdited: boolean;
  createdAt: number;
}

export interface CreateConversationInput {
  roleId: string;
  title?: string;
}

export interface UpdateConversationInput {
  roleId?: string;
  title?: string;
}

export interface CreateMessageInput {
  id?: string;
  sender: MessageSender;
  content: string;
  audioUrl?: string | null;
}

export interface UpdateMessageInput {
  content: string;
}

export interface TruncateMessagesResult {
  deletedCount: number;
}
