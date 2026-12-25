import { api } from '../../api';
import { resolveProviderModelControls, sanitizeEffortForLevels } from '../../lib/aiModels';
import {
  driveOfPath,
  mergeProposalsIntoScan,
  normalizeAgentDriveFilter,
  readExplicitChatCollapsedPref,
  recalcScanTotals,
  removeChatMessage,
  removeChatTurnForRetry,
  resolveAutoAgentDriveFilter,
  toPersistedChatMessages,
  WELCOME_CHAT,
  writeExplicitChatCollapsedPref,
} from '../../lib/aiSession';
import { providerSupportsImages, resolveActiveProvider } from '../../lib/provider';
import { tx } from '../../lib/i18n';
import { normalizeTheme } from '../../lib/skins';
import type { ChatEntry, ChatMsg, ScanResult } from '../../types';
import {
  defaultChecked,
  rt,
  TOOL_CATS,
  type State,
  type StoreGet,
  type StoreSet,
} from '../storeShared';

export type ChatSliceActions = Pick<
  State,
  | 'handleStreamEvent'
  | 'stopChat'
  | 'setChatCollapsed'
  | 'toggleChatCollapsed'
  | 'sendChat'
  | 'deleteChatMessage'
  | 'retryChatMessage'
  | 'clearChat'
  | 'extractProposalsForMessage'
  | 'setAgentDriveFilter'
  | 'clearAgentProposals'
  | 'refreshAgents'
  | 'refreshModels'
  | 'setModel'
  | 'setEffort'
>;

export function createChatSlice(set: StoreSet, get: StoreGet): ChatSliceActions {
  return {
  handleStreamEvent(ev) {
    if (ev.requestId !== get().activeChatReqId) return;
    if (ev.kind === 'tool') {
      set((st) => ({
        activeTool: ev.tool,
        chat: st.chat.map((m) =>
          m.id === ev.requestId
            ? { ...m, tools: [...(m.tools ?? []), ev.tool], model: ev.model || m.model }
            : m,
        ),
      }));
    } else if (ev.kind === 'status') {
      set({ activeStatus: ev.text || null });
    } else if (ev.kind === 'delta' && ev.text) {
      set((st) => ({
        activeTool: null,
        activeStatus: null,
        chat: st.chat.map((m) =>
          m.id === ev.requestId
            ? { ...m, content: m.content + ev.text, model: ev.model || m.model }
            : m,
        ),
      }));
    } else if (ev.kind === 'done') {
      set({ activeTool: null, activeStatus: null });
    }
  },

  stopChat() {
    const reqId = get().activeChatReqId;
    if (!reqId) return;
    void api.chatCancel(reqId);
  },

  setChatCollapsed(v) {
    set({ chatCollapsed: v, autoCollapsedChat: false });
    writeExplicitChatCollapsedPref(v);
  },

  toggleChatCollapsed() {
    get().setChatCollapsed(!get().chatCollapsed);
  },

  async sendChat(text, images = []) {
    if (get().chatCollapsed) {
      set({ chatCollapsed: false, autoCollapsedChat: false });
    }
    const activeProv = resolveActiveProvider(get().settings, get().agents);
    if (!activeProv.connected) {
      get().toast_(
        activeProv.id === 'offline'
          ? tx(
              '当前已设为纯离线模式；如需 AI 问答请前往「设置 → AI 助手」开启',
              'AI is in Offline mode; enable it in Settings → AI Advisor if needed.',
            )
          : tx(
              '尚未连接 AI 助手（不影响全部本地清理）；可前往配置国产云模型或本机 AI',
              'AI Advisor is not connected yet (all local cleaning works offline). Configure a local CLI or cloud API in Settings.',
            ),
        {
          label: tx('去配置 AI', 'Configure AI'),
          onClick: () => get().showSettings(true, 'agent'),
        },
      );
      return;
    }
    const imgs = images.filter((u) => typeof u === 'string' && u.startsWith('data:image/')).slice(0, 4);
    const t =
      text.trim() ||
      (imgs.length > 0
        ? tx(
            '请分析这些截图里哪些目录或网站数据可以安全清理，核实真实路径后帮我加入左侧「AI 推荐」。',
            'Analyze these screenshots to see which folders or site data are safe to clean, verify real paths on disk, and add them to AI Picks.',
          )
        : '');
    if ((!t && imgs.length === 0) || get().sending) return;

    const myChatSeq = ++rt.chatSeq;
    const curSupportsImages = providerSupportsImages(activeProv);

    const validEntries = get().chat.filter(
      (c) => !c.error && !c.streaming && (c.content.trim().length > 0 || (c.images?.length ?? 0) > 0),
    );
    let remainingImgSlots = imgs.length > 0 ? 1 : 2;
    const keepImgIds = new Set<string>();
    if (curSupportsImages) {
      for (let i = validEntries.length - 1; i >= 0 && remainingImgSlots > 0; i -= 1) {
        const e = validEntries[i];
        if (e.role === 'me' && !e.noForwardImages && e.images && e.images.length > 0) {
          keepImgIds.add(e.id);
          remainingImgSlots -= 1;
        }
      }
    }
    const history: ChatMsg[] = validEntries.map((c) =>
      c.role === 'me' && keepImgIds.has(c.id) && c.images?.length
        ? { role: 'user', content: c.content, images: c.images }
        : { role: c.role === 'me' ? 'user' : 'assistant', content: c.content },
    );

    const reqId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    set({
      chat: [
        ...get().chat,
        {
          id: `u_${reqId}`,
          role: 'me',
          content: t,
          images: imgs.length > 0 ? imgs : undefined,
          noForwardImages: imgs.length > 0 && !curSupportsImages,
        },
        { id: reqId, role: 'ai', content: '', tools: [], streaming: true },
      ],
      sending: true,
      activeChatReqId: reqId,
      activeTool: null,
      activeStatus: tx('正在连接 AI 助手…', 'Connecting to AI Advisor…'),
    });

    try {
      const curMsg: ChatMsg = imgs.length > 0 ? { role: 'user', content: t, images: imgs } : { role: 'user', content: t };
      const r = await api.chatStream(reqId, [...history, curMsg]);
      if (myChatSeq !== rt.chatSeq) return;
      const proposals = r.proposals ?? [];
      const uninstallProposals = r.uninstallProposals ?? [];
      const focusDrives = r.focusDrives ?? [];
      let newlyAddedProposals = 0;
      let resolvedDriveFilter = get().agentDriveFilter;
      set((st) => {
        let nextScan = st.scan;
        let nextChecked = st.checked;
        let nextScene = st.scene;
        let nextCat = st.cat;
        let nextLastClean = st.lastClean;

        if (r.updatedScan && !st.scanning && !st.cleaning) {
          const prevAgentCat = st.scan?.categories.find((c) => c.id === 'agent');
          const fresh: ScanResult = { ...r.updatedScan, categories: [...r.updatedScan.categories] };
          if (prevAgentCat && prevAgentCat.items.length > 0) {
            const idx = fresh.categories.findIndex((c) => c.group === 2);
            fresh.categories =
              idx >= 0
                ? [...fresh.categories.slice(0, idx), prevAgentCat, ...fresh.categories.slice(idx)]
                : [...fresh.categories, prevAgentCat];
          }
          nextScan = recalcScanTotals(fresh);
          const freshChecked = defaultChecked(nextScan);
          if (st.scan) {
            const prevIds = new Set(st.scan.categories.flatMap((c) => c.items.map((it) => it.id)));
            for (const id of prevIds) {
              if (!st.checked[id]) {
                delete freshChecked[id];
              }
            }
          }
          nextChecked = freshChecked;
          nextLastClean = null;
          if (nextScene === 'idle') nextScene = 'result';
          if (!TOOL_CATS.has(nextCat) && nextCat !== 'agent') {
            nextCat = 'sys';
          }
        }

        let unread = st.unreadProposals;
        let nextAgentDriveFilter = st.agentDriveFilter;
        if (proposals.length > 0) {
          const merged = mergeProposalsIntoScan(nextScan, nextChecked, proposals);
          nextScan = merged.scan;
          nextChecked = merged.checked;
          newlyAddedProposals = merged.addedCount;
          if (nextScene === 'idle') nextScene = 'result';
          unread = nextCat === 'agent' ? 0 : unread + merged.addedCount;
          nextAgentDriveFilter = resolveAutoAgentDriveFilter(
            focusDrives,
            proposals,
            st.agentDriveFilter,
          );
          if (nextAgentDriveFilter !== 'ALL') {
            const cleanedChecked = { ...nextChecked };
            for (const it of nextScan.categories.find((c) => c.id === 'agent')?.items ?? []) {
              if (driveOfPath(it.path) !== nextAgentDriveFilter) {
                delete cleanedChecked[it.id];
              }
            }
            nextChecked = cleanedChecked;
          }
        }
        resolvedDriveFilter = nextAgentDriveFilter;

        const nextDeepScan =
          !st.deepScanning && !st.cleaning && r.updatedDeepScan ? r.updatedDeepScan : st.deepScan;
        let nextDeepChecked = st.deepChecked;
        let nextDeepUnlocked = st.deepUnlocked;
        if (nextDeepScan !== st.deepScan && nextDeepScan) {
          const validIds = new Set(nextDeepScan.items.map((it) => it.id));
          nextDeepChecked = Object.fromEntries(
            Object.entries(st.deepChecked).filter(([k]) => validIds.has(k)),
          );
          nextDeepUnlocked = Object.fromEntries(
            Object.entries(st.deepUnlocked).filter(([k]) => validIds.has(k)),
          );
        }

        return {
          scan: nextScan,
          deepScan: nextDeepScan,
          deepChecked: nextDeepChecked,
          deepUnlocked: nextDeepUnlocked,
          checked: nextChecked,
          scene: nextScene,
          cat: nextCat,
          lastClean: nextLastClean,
          unreadProposals: unread,
          agentDriveFilter: nextAgentDriveFilter,
          chat: st.chat.map((m) =>
            m.id === reqId
              ? {
                  ...m,
                  content: r.content,
                  tools: r.tools,
                  model: r.model,
                  proposals,
                  uninstallProposals,
                  streaming: false,
                }
              : m,
          ),
          sending: false,
          activeChatReqId: null,
          activeTool: null,
          activeStatus: null,
        };
      });

      void api.saveAiChatHistory(toPersistedChatMessages(get().chat));
      if (r.updatedScan) {
        void get().refreshDisks();
      }
      if (proposals.length > 0) {
        const drvTagZh =
          resolvedDriveFilter !== 'ALL' ? `（仅 ${resolvedDriveFilter.replace(':', '')} 盘）` : '';
        const drvTagEn = resolvedDriveFilter !== 'ALL' ? ` (${resolvedDriveFilter} only)` : '';
        get().toast_(
          newlyAddedProposals > 0
            ? tx(
                `已加入 ${newlyAddedProposals} 条到左侧「AI 推荐」${drvTagZh}（默认未勾选，点击查看）`,
                `Added ${newlyAddedProposals} suggestion${newlyAddedProposals > 1 ? 's' : ''} to AI Picks${drvTagEn} (unchecked — click to review)`,
              )
            : tx(
                `已更新左侧「AI 推荐」中的 ${proposals.length} 条建议${drvTagZh}（默认未勾选）`,
                `Updated ${proposals.length} item${proposals.length > 1 ? 's' : ''} in AI Picks${drvTagEn} (unchecked)`,
              ),
        );
      }
    } catch (e) {
      if (myChatSeq !== rt.chatSeq) return;
      const errText = String(e);
      const cancelled = errText.includes('已停止生成');
      set((st) => ({
        chat: st.chat.map((m) =>
          m.id === reqId
            ? {
                ...m,
                content: cancelled
                  ? m.content
                    ? `${m.content}\n\n${tx('（已停止生成）', '(Generation stopped)')}`
                    : tx('已停止生成。', 'Generation stopped.')
                  : m.content
                    ? `${m.content}\n\n${tx(`（生成中断：${errText}）`, `(Interrupted: ${errText})`)}`
                    : tx(`出错了：${errText}`, `Error: ${errText}`),
                error: !cancelled,
                streaming: false,
              }
            : m.id === `u_${reqId}`
              ? { ...m, error: !cancelled }
              : m,
        ),
        sending: false,
        activeChatReqId: null,
        activeTool: null,
        activeStatus: null,
      }));
      void api.saveAiChatHistory(toPersistedChatMessages(get().chat));
    }
  },

  deleteChatMessage(msgId) {
    if (get().sending || !msgId || msgId === 'welcome') return;
    const prevChat = get().chat;
    const nextChat = removeChatMessage(prevChat, msgId);
    if (nextChat.length === prevChat.length) return;
    const snapSeq = ++rt.chatSeq;
    const wasExtracting = get().extractingMsgId === msgId;
    if (wasExtracting) {
      rt.extractSeq++;
    }
    set({
      chat: nextChat,
      ...(wasExtracting ? { extractingMsgId: null } : {}),
    });
    const persisted = toPersistedChatMessages(nextChat);
    if (persisted.length === 0) {
      void api.clearAiChatHistory();
    } else {
      void api.saveAiChatHistory(persisted);
    }
    get().toast_(tx('已删除该条消息', 'Message deleted'), {
      label: tx('撤销', 'Undo'),
      onClick: () => {
        if (get().sending || rt.chatSeq !== snapSeq) return;
        set({ chat: prevChat });
        void api.saveAiChatHistory(toPersistedChatMessages(prevChat));
        get().toast_(tx('已恢复该条消息', 'Message restored'));
      },
    });
  },

  async retryChatMessage(aiMsgId) {
    if (get().sending) return;
    const cur = get().chat;
    const idx = cur.findIndex((m) => m.id === aiMsgId && m.role === 'ai' && !m.streaming);
    if (idx <= 0) return;
    const prevUser = cur[idx - 1];
    if (!prevUser || prevUser.role !== 'me') return;
    const promptText = prevUser.content;
    const promptImages = prevUser.images ?? [];
    const activeProv = resolveActiveProvider(get().settings, get().agents);
    if (!activeProv.connected) {
      await get().sendChat(promptText, promptImages);
      return;
    }
    const cleaned = removeChatTurnForRetry(cur, aiMsgId);
    set({ chat: cleaned });
    await get().sendChat(promptText, promptImages);
  },

  clearChat() {
    if (get().sending) return;
    const prevChat = get().chat;
    const removedCount = prevChat.filter((m) => m.id !== 'welcome').length;
    if (removedCount === 0) return;
    const snapSeq = ++rt.chatSeq;
    rt.extractSeq++;
    void api.clearAiChatHistory();
    set({
      chat: [WELCOME_CHAT],
      activeTool: null,
      activeStatus: null,
      activeChatReqId: null,
      extractingMsgId: null,
    });
    get().toast_(
      tx(`已清空 ${removedCount} 条对话记录`, `Cleared ${removedCount} message${removedCount > 1 ? 's' : ''}`),
      {
        label: tx('撤销', 'Undo'),
        onClick: () => {
          if (get().sending || rt.chatSeq !== snapSeq) return;
          set({ chat: prevChat });
          void api.saveAiChatHistory(toPersistedChatMessages(prevChat));
          get().toast_(tx('已恢复对话记录', 'Chat history restored'));
        },
      },
    );
  },

  async extractProposalsForMessage(msgId) {
    if (get().extractingMsgId || get().sending) return;
    const msg = get().chat.find((m) => m.id === msgId);
    if (!msg || !msg.content.trim()) return;
    const myExtractSeq = ++rt.extractSeq;
    set((st) => ({
      extractingMsgId: msgId,
      chat: st.chat.map((m) =>
        m.id === msgId
          ? { ...m, extractNote: undefined, extractReasons: undefined, suggestApps: false }
          : m,
      ),
    }));
    try {
      const res = await api.extractChatProposals(msg.content);
      if (myExtractSeq !== rt.extractSeq) return;
      const proposals = res.proposals ?? [];
      if (proposals.length > 0) {
        set((st) => {
          const { scan, checked } = mergeProposalsIntoScan(st.scan, st.checked, proposals);
          const nextDriveFilter = resolveAutoAgentDriveFilter(
            undefined,
            proposals,
            st.agentDriveFilter,
          );
          const nextChecked = { ...checked };
          if (nextDriveFilter !== 'ALL') {
            for (const it of scan.categories.find((c) => c.id === 'agent')?.items ?? []) {
              if (driveOfPath(it.path) !== nextDriveFilter) {
                delete nextChecked[it.id];
              }
            }
          }
          return {
            scan,
            scene: st.scene === 'idle' ? 'result' : st.scene,
            checked: nextChecked,
            cat: 'agent',
            agentDriveFilter: nextDriveFilter,
            unreadProposals: 0,
            extractingMsgId: null,
            chat: st.chat.map((m) =>
              m.id === msgId
                ? { ...m, proposals, extractNote: undefined, extractReasons: undefined, suggestApps: false }
                : m,
            ),
          };
        });
        void api.saveAiChatHistory(toPersistedChatMessages(get().chat));
      } else {
        set((st) => ({
          extractingMsgId: null,
          chat: st.chat.map((m) =>
            m.id === msgId
              ? {
                  ...m,
                  extractNote: res.message,
                  extractReasons: res.rejectedReasons ?? [],
                  suggestApps: !!res.hasAppRoot,
                }
              : m,
          ),
        }));
      }
      get().toast_(res.message);
    } catch (e) {
      if (myExtractSeq !== rt.extractSeq) return;
      const errText = tx(`提取失败：${String(e)}`, `Extraction failed: ${String(e)}`);
      set((st) => ({
        extractingMsgId: null,
        chat: st.chat.map((m) => (m.id === msgId ? { ...m, extractNote: errText } : m)),
      }));
      get().toast_(errText);
    }
  },

  setAgentDriveFilter(drive) {
    const norm = normalizeAgentDriveFilter(drive);
    set((st) => {
      const checked = { ...st.checked };
      if (norm !== 'ALL') {
        for (const it of st.scan?.categories.find((c) => c.id === 'agent')?.items ?? []) {
          if (driveOfPath(it.path) !== norm) {
            delete checked[it.id];
          }
        }
      }
      return { agentDriveFilter: norm, checked };
    });
  },

  clearAgentProposals(scopeDrive) {
    rt.agentGen++;
    const norm = normalizeAgentDriveFilter(scopeDrive);
    void api.clearAgentProposals(norm === 'ALL' ? undefined : norm);
    const scan = get().scan;
    if (!scan) return;
    const agentCat = scan.categories.find((c) => c.id === 'agent');
    const checked = { ...get().checked };
    if (norm === 'ALL') {
      for (const item of agentCat?.items ?? []) {
        delete checked[item.id];
      }
      set((st) => ({
        scan: recalcScanTotals({ ...scan, categories: scan.categories.filter((c) => c.id !== 'agent') }),
        checked,
        unreadProposals: 0,
        agentDriveFilter: 'ALL',
        cat: st.cat === 'agent' ? 'sys' : st.cat,
        chat: st.chat.map((m) => (m.proposals?.length ? { ...m, proposals: undefined } : m)),
      }));
      void api.saveAiChatHistory(toPersistedChatMessages(get().chat));
      get().toast_(tx('已清空 AI 推荐列表', 'Cleared AI Picks'));
      return;
    }

    const keptItems = (agentCat?.items ?? []).filter((item) => {
      if (driveOfPath(item.path) === norm) {
        delete checked[item.id];
        return false;
      }
      return true;
    });
    const nextCats =
      keptItems.length === 0
        ? scan.categories.filter((c) => c.id !== 'agent')
        : scan.categories.map((c) => (c.id === 'agent' ? { ...c, items: keptItems } : c));
    set((st) => ({
      scan: recalcScanTotals({ ...scan, categories: nextCats }),
      checked,
      unreadProposals: Math.min(st.unreadProposals, keptItems.length),
      agentDriveFilter: 'ALL',
      cat: keptItems.length === 0 && st.cat === 'agent' ? 'sys' : st.cat,
      chat: st.chat.map((m) => {
        if (!m.proposals?.length) return m;
        const left = m.proposals.filter((p) => driveOfPath(p.path) !== norm);
        return { ...m, proposals: left.length > 0 ? left : undefined };
      }),
    }));
    void api.saveAiChatHistory(toPersistedChatMessages(get().chat));
    get().toast_(
      tx(
        `已清空 ${norm.replace(':', '')} 盘 AI 推荐`,
        `Cleared ${norm} AI Picks`,
      ),
    );
  },

  async refreshAgents() {
    try {
      const agents = await api.detectAgents();
      const active = resolveActiveProvider(get().settings, agents);
      const explicit = readExplicitChatCollapsedPref();
      const shouldAutoOpen =
        active.connected && explicit === null && get().autoCollapsedChat && get().chatCollapsed;
      set({
        agents,
        ...(shouldAutoOpen ? { chatCollapsed: false, autoCollapsedChat: false } : {}),
      });
      await get().refreshModels();
    } catch {
      /* ignore */
    }
  },

  async refreshModels() {
    const mySeq = ++rt.modelsSeq;
    const { settings, agents } = get();
    const active = resolveActiveProvider(settings, agents);
    if (active.kind !== 'http' || !active.endpoint) {
      if (mySeq === rt.modelsSeq) set({ models: [] });
      return;
    }
    try {
      const hasSaved = !!settings?.hasApiKey && !settings?.clearApiKey;
      const key =
        active.id === 'custom'
          ? (settings?.apiKey ?? '')
          : active.id === 'magpie'
            ? settings?.apiKey?.trim() || (hasSaved ? '' : 'magpie')
            : active.id === 'ccswitch'
              ? settings?.apiKey?.trim() || (hasSaved ? '' : 'PROXY_MANAGED')
              : '';
      const r = await api.probe(active.endpoint, key);
      if (mySeq !== rt.modelsSeq) return;
      set({ models: r.ok ? r.models : [] });
    } catch {
      if (mySeq === rt.modelsSeq) set({ models: [] });
    }
  },

  async setModel(id) {
    const s = get().settings;
    if (!s) return;
    const mySeq = ++rt.modelPrefSeq;
    const prevSettings = s;
    const active = resolveActiveProvider(s, get().agents);
    const resolved = resolveProviderModelControls(active, get().agents, get().models, id);
    const cleanId = id ? resolved.canonicalModelId || id : '';
    const nextEffort = sanitizeEffortForLevels(s.reasoningEffort ?? '', resolved.effortLevels);
    const effortChanged = nextEffort !== (s.reasoningEffort ?? '');
    set({
      settings: {
        ...s,
        model: cleanId,
        reasoningEffort: effortChanged ? nextEffort : s.reasoningEffort,
      },
    });
    try {
      const fresh = await api.patchUiPrefs(
        effortChanged ? { model: cleanId, reasoningEffort: nextEffort } : { model: cleanId },
      );
      if (mySeq !== rt.modelPrefSeq) return;
      set({ settings: { ...fresh, theme: normalizeTheme(fresh.theme) } });
      const m = resolved.models.find((x) => x.id === cleanId);
      get().toast_(
        tx(
          `已切换模型：${m ? m.label : cleanId || '自动选择'}`,
          `Model switched: ${m ? m.label : cleanId || 'Auto'}`,
        ),
      );
    } catch (e) {
      if (mySeq === rt.modelPrefSeq) {
        set({ settings: prevSettings });
        get().toast_(tx(`切换模型失败：${String(e)}`, `Failed to switch model: ${String(e)}`));
      }
    }
  },

  async setEffort(eff) {
    const s = get().settings;
    if (!s) return;
    const mySeq = ++rt.effortPrefSeq;
    const prevSettings = s;
    // 若用户点击「恢复默认」且旧模型名自带后缀档位（如 gemini-4-neon-xhigh），同步规范化为干净模型 ID 避免隐式档位立即反弹
    let normalizedModel = s.model;
    if (!eff && s.model) {
      const active = resolveActiveProvider(s, get().agents);
      const resolved = resolveProviderModelControls(active, get().agents, get().models, s.model);
      if (resolved.impliedEffort && resolved.canonicalModelId && resolved.canonicalModelId !== s.model) {
        normalizedModel = resolved.canonicalModelId;
      }
    }
    const modelChanged = normalizedModel !== s.model;
    set({
      settings: {
        ...s,
        model: normalizedModel,
        reasoningEffort: eff,
      },
    });
    try {
      const fresh = await api.patchUiPrefs(
        modelChanged ? { model: normalizedModel, reasoningEffort: eff } : { reasoningEffort: eff },
      );
      if (mySeq !== rt.effortPrefSeq) return;
      set({ settings: { ...fresh, theme: normalizeTheme(fresh.theme) } });
    } catch (e) {
      if (mySeq === rt.effortPrefSeq) {
        set({ settings: prevSettings });
        get().toast_(tx(`保存思考深度失败：${String(e)}`, `Failed to save reasoning level: ${String(e)}`));
      }
    }
  },

  };
}
