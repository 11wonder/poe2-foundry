import { create } from 'zustand';
import type { AgentMode, ChatMessage, ConvMeta } from '@p2f/types';

export interface ChatState {
  conversations: ConvMeta[];
  activeConvId: string | null;
  messages: ChatMessage[];
  agentMode: AgentMode;
  concise: boolean;
  isStreaming: boolean;
  draft: string;
  setConversations: (conversations: ConvMeta[]) => void;
  setActiveConv: (id: string | null, messages?: ChatMessage[]) => void;
  appendMessage: (msg: ChatMessage) => void;
  updateLastAssistantContent: (text: string) => void;
  setAgentMode: (mode: AgentMode) => void;
  setConcise: (concise: boolean) => void;
  setIsStreaming: (isStreaming: boolean) => void;
  setDraft: (draft: string) => void;
  clearMessages: () => void;
}

export const useChatStore = create<ChatState>((set) => ({
  conversations: [],
  activeConvId: null,
  messages: [],
  agentMode: 'single',
  concise: false,
  isStreaming: false,
  draft: '',
  setConversations: (conversations) => set({ conversations }),
  setActiveConv: (activeConvId, messages = []) => set({ activeConvId, messages }),
  appendMessage: (msg) => set((s) => ({ messages: [...s.messages, msg] })),
  updateLastAssistantContent: (text) =>
    set((s) => {
      const next = [...s.messages];
      for (let i = next.length - 1; i >= 0; i--) {
        if (next[i].role === 'assistant') {
          next[i] = { ...next[i], content: text };
          break;
        }
      }
      return { messages: next };
    }),
  setAgentMode: (agentMode) => set({ agentMode }),
  setConcise: (concise) => set({ concise }),
  setIsStreaming: (isStreaming) => set({ isStreaming }),
  setDraft: (draft) => set({ draft }),
  clearMessages: () => set({ messages: [] }),
}));
