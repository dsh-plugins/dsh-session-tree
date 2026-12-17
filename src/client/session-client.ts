import type { ComponentType } from 'react';

/** 可观察的官方会话状态，供扩展订阅运行状态与草稿变化。 */
export interface SessionObservable<T> {
  getSnapshot(): T;
  subscribe(listener: () => void): () => void;
}

/** 发送接口支持的附件格式；旧消息的附件由服务端按原始下标保留。 */
export type SessionPromptPart =
  | { type: 'text'; text: string }
  | { type: 'image'; mediaType: string; data: string; name?: string }
  | { type: 'file'; receiptId: string }
  | { type: 'retained'; index: number };

/** 官方输入系统持有的浏览器附件，释放前可重复序列化。 */
export interface SessionDraftAttachment {
  id: string;
  kind: 'image' | 'file';
  file: File;
  previewUrl?: string;
}

/** 撤回附件的下载信息；下载地址必须来自同源授权接口。 */
export interface SessionRestoredAttachment {
  name: string;
  mediaType?: string;
  url?: string;
  data?: string;
}

/** 插件使用的会话客户端能力，基于官方 0.3.0-rc.3 槽位与服务。 */
export interface SessionClient {
  registerUserActions(id: string, component: ComponentType<{ sessionId: string; messageId: string }>): () => void;
  registerAssistantActions(id: string, component: ComponentType<{ sessionId: string; messageId: string }>): () => void;
  registerComposerDock(id: string, component: ComponentType<{ sessionId: string }>): () => void;
  registerHeaderAction(id: string, component: ComponentType<{ sessionId: string }>): () => void;
  session(sessionId: string): SessionObservable<{ running: boolean }>;
  createAttachments(sessionId: string, files: readonly File[]): readonly SessionDraftAttachment[];
  serializeAttachments(ids: readonly string[]): Promise<readonly SessionPromptPart[]>;
  releaseAttachment(id: string): void;
  restoreDraft(sessionId: string, draft: { text: string; attachments: readonly SessionRestoredAttachment[] }): Promise<void>;
  refreshHistory(sessionId: string): Promise<void>;
  dispose(): void;
}

/** 仅依赖 Cordis 的公开服务读取与生命周期入口。 */
export interface SessionClientContext {
  get(name: string): unknown;
  effect?(effect: () => (() => void) | void): unknown;
}

interface Slots {
  register(options: { name: string; id: string; order?: number }, component: ComponentType<Record<string, unknown>>): () => void;
  inject(name: string, callback: () => (() => void)): () => void;
}

interface SessionFace extends SessionObservable<{
  running: boolean;
  removed: boolean;
  subagent?: unknown;
  openState: 'cold' | 'loading' | 'open' | 'error';
  openError: { message?: string } | null;
}> {
  resync(): Promise<void>;
}

interface InputFace {
  state: SessionObservable<{ draft: string; draftRev: number; phase: string; attachmentIds: readonly string[]; occurrences: readonly unknown[]; claim?: unknown }>;
  setDraft(text: string): void;
  addAttachments(ids: readonly string[]): boolean;
  removeAttachment(id: string): boolean;
  focus(): void;
}

interface ConversationFace {
  input: { for(scope: unknown): InputFace };
  createDrafts(sessionId: string, files: readonly File[], uploadImages: boolean): readonly SessionDraftAttachment[];
  serializeDraftAttachments(ids: readonly string[]): Promise<{ attachments: readonly SessionPromptPart[] }>;
  releaseDraftAttachment(id: string): void;
}

interface SessionsFace {
  scope(sessionId: string): unknown;
  binding(sessionId: string): { session: SessionFace } | undefined;
  refresh(): Promise<void>;
  refreshProjections(sessionId: string): Promise<void>;
  /** DSH 公开的控制基线重建入口，清除旧投影序列水位。 */
  handleConnected(): void;
}

/** 基于 DSH 0.3.0-rc.3 官方 `slots` / `sessions` / `conversation` 服务构造客户端接口。 */
export function createSessionClient(ctx: SessionClientContext): SessionClient {
  const disposers = new Set<() => void>();
  let disposed = false;

  function service<T>(name: string): T {
    const value = ctx.get(name);
    if (!value) {
      throw new Error(`[dsh-session-tree] 客户端缺少 ${name} 服务。`);
    }
    return value as T;
  }

  function input(sessionId: string): InputFace {
    const scope = service<SessionsFace>('sessions').scope(sessionId);
    if (!scope) {
      throw new Error('目标会话已关闭，请重新打开会话。');
    }
    return service<ConversationFace>('conversation').input.for(scope);
  }

  function session(sessionId: string): SessionFace {
    const binding = service<SessionsFace>('sessions').binding(sessionId);
    if (!binding) {
      throw new Error('目标会话已关闭，请重新打开会话。');
    }
    return binding.session;
  }

  function registerList(slotName: string, id: string, component: ComponentType<Record<string, unknown>>): () => void {
    if (disposed) {
      return () => {};
    }
    const slots = service<Slots>('slots');
    const off = slots.inject(slotName, () => slots.register({ name: slotName, id, order: 90 }, component));
    const release = () => {
      off();
      disposers.delete(release);
    };
    disposers.add(release);
    return release;
  }

  function createAttachments(sessionId: string, files: readonly File[]): readonly SessionDraftAttachment[] {
    return service<ConversationFace>('conversation').createDrafts(sessionId, files, !session(sessionId).getSnapshot().subagent);
  }

  async function readFile(attachment: SessionRestoredAttachment): Promise<File> {
    if (attachment.data !== undefined) {
      const binary = atob(attachment.data);
      const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
      return new File([bytes], attachment.name, { type: attachment.mediaType ?? 'application/octet-stream' });
    }
    if (!attachment.url) {
      throw new Error(`附件 ${attachment.name} 缺少授权下载地址，已保留撤回内容，请重试恢复草稿。`);
    }
    const url = new URL(attachment.url, location.href);
    if (url.origin !== location.origin) {
      throw new Error('撤回附件下载地址必须与当前应用同源。');
    }
    const response = await fetch(url, { credentials: 'same-origin' });
    if (!response.ok) {
      throw new Error(`附件 ${attachment.name} 下载失败（${response.status}）。`);
    }
    return new File([await response.blob()], attachment.name, { type: attachment.mediaType ?? response.headers.get('Content-Type') ?? 'application/octet-stream' });
  }

  return {
    registerUserActions(id, component) {
      return registerList('conversation.chat.user-actions', id, component as ComponentType<Record<string, unknown>>);
    },
    registerAssistantActions(id, component) {
      return registerList('conversation.chat.assistant-actions', id, component as ComponentType<Record<string, unknown>>);
    },
    registerComposerDock(id, component) {
      return registerList('conversation.composer.dock', id, component as ComponentType<Record<string, unknown>>);
    },
    registerHeaderAction(id, component) {
      return registerList('conversation.session.header.actions', id, component as ComponentType<Record<string, unknown>>);
    },
    session,
    createAttachments,
    async serializeAttachments(ids) {
      return (await service<ConversationFace>('conversation').serializeDraftAttachments(ids)).attachments;
    },
    releaseAttachment(id) {
      service<ConversationFace>('conversation').releaseDraftAttachment(id);
    },
    async restoreDraft(sessionId, draft) {
      const target = input(sessionId);
      const before = target.state.getSnapshot();
      if (!['plain', 'claimed'].includes(before.phase)) {
        throw new Error('输入框正在发送，请完成后重试恢复草稿。');
      }
      if (before.occurrences.length > 0 || before.claim) {
        throw new Error('当前输入框含引用或命令，请先处理当前草稿，再恢复已撤回的消息。');
      }
      const files = await Promise.all(draft.attachments.map(readFile));
      const after = target.state.getSnapshot();
      if (after.draftRev !== before.draftRev || after.phase !== before.phase || after.attachmentIds !== before.attachmentIds) {
        throw new Error('下载附件期间草稿已变化，请重试恢复，避免覆盖新输入。');
      }
      const attachments = createAttachments(sessionId, files);
      if (!target.addAttachments(attachments.map(attachment => attachment.id))) {
        for (const attachment of attachments) {
          service<ConversationFace>('conversation').releaseDraftAttachment(attachment.id);
        }
        throw new Error('输入框正在发送，请完成后重试恢复草稿。');
      }
      target.setDraft([after.draft, draft.text].filter(Boolean).join('\n\n'));
      target.focus();
    },
    async refreshHistory(sessionId) {
      const target = session(sessionId);
      if (target.getSnapshot().removed) {
        throw new Error('宿主已注销当前会话实例，请重新打开会话以加载新实例。');
      }
      const sessions = service<SessionsFace>('sessions');
      // 分支替换会回退事件序号，先撤销旧投影水位再接收新历史基线。
      sessions.handleConnected();
      await Promise.all([
        sessions.refresh(),
        sessions.refreshProjections(sessionId),
        target.resync(),
      ]);
      const snapshot = target.getSnapshot();
      if (snapshot.removed) {
        throw new Error('宿主已注销当前会话实例，请重新打开会话以加载新实例。');
      }
      if (snapshot.openState === 'error') {
        throw new Error(`会话历史刷新失败：${snapshot.openError?.message ?? '无法读取新分支历史'}`);
      }
    },
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      for (const release of [...disposers]) {
        release();
      }
    },
  };
}
