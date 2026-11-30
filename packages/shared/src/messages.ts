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
