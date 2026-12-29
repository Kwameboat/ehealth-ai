import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import * as ImagePicker from 'expo-image-picker';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  FlatList,
  Image,
  KeyboardAvoidingView,
  Modal,
  ScrollView,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import AppBottomNav from '../Components/AppBottomNav';
import ChatInputBar from '../Components/ChatInputBar';
import ResponsiveContainer from '../Components/ResponsiveContainer';
import LanguageButton from '../Components/LanguagePicker';
import ThemeToggleButton from '../Components/ThemeToggleButton';
import ListenButton from '../Components/ListenButton';
import { languageById, useChatLanguage } from '../services/chatLanguage';
import { isGhanaLang, loadGhanaVoiceStatus, stopSpeaking } from '../services/replySpeech';
import { AI_ASSISTANT_NAME, getUserFirstName } from '../constants/branding';
import { SMART_WELCOME, SUGGESTION_CHIPS } from '../constants/smartAssistant';
import { useAuth } from '../Context/AuthContext';
import { useMedTheme } from '../hooks/useMedTheme';
import { useResponsive } from '../hooks/useResponsive';
import { attachmentToBase64, guessImageMimeType } from '../services/fileToBase64';
import { useChatVoiceInput } from '../hooks/useChatVoiceInput';
import { pickChatAttachments } from '../services/chatAttachmentPicker';
import { sendChatMessage } from '../services/geminiChat';
import { saveRecentChatTopic } from '../services/chatStorage';
import { takeStashedAttachments } from '../services/attachmentBridge';
import LogoLoader from '../Components/LogoLoader';
import {
  archiveChat,
  clearCurrentChat,
  deletePastChat,
  isWorthKeeping,
  loadChat,
  loadPastChats,
  saveChat,
  takePastChat,
} from '../services/chatHistoryStore';
import { makeThumbnail } from '../services/imageShrink';
import { takePendingNativePhoto } from '../services/webFilePicker';

const MAX_PDF_BYTES = 8 * 1024 * 1024;

function createMessage(role, text, attachment = null, status = 'sent', actions = null) {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
    role,
    text,
    attachment,
    ts: new Date(),
    status,
    actions: actions || null,
  };
}

function welcomeMessage(firstName) {
  return { ...createMessage('assistant', SMART_WELCOME(firstName)), lang: 'en' };
}

export default function MedicalChatScreen({ navigation, route }) {
  const med = useMedTheme();
  const styles = useMemo(() => createStyles(med), [med.isDarkMode]);
  const r = useResponsive();
  const { user } = useAuth();
  const uid = user?.id || user?.email || 'guest';
  const firstName = getUserFirstName(user);
  const initialMessage = route.params?.initialMessage;
  const [messages, setMessages] = useState([welcomeMessage(firstName)]);
  const [chatLang] = useChatLanguage();
  const [ghanaVoice, setGhanaVoice] = useState(false);
  useEffect(() => {
    let alive = true;
    loadGhanaVoiceStatus().then((st) => alive && setGhanaVoice(!!st?.enabled));
    return () => {
      alive = false;
      stopSpeaking();
    };
  }, []);
  const [input, setInput] = useState('');
  const [pendingAttachments, setPendingAttachments] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [typingLabel, setTypingLabel] = useState('');
  const handledSendIdRef = useRef(null);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const handleSendRef = useRef(null);
  const [failedPayload, setFailedPayload] = useState(null);
  const listRef = useRef(null);
  // Follow new messages only while the person is at the bottom of the chat. Content also changes
  // size while they read (Listen button, more messages loading as they scroll up, pictures):
  // that must not pull them back down.
  const atBottomRef = useRef(true);
  const autoScrollUntilRef = useRef(0);
  const lastCountRef = useRef(messages.length);
  const [showJump, setShowJump] = useState(false);
  const [unseenReply, setUnseenReply] = useState(false);

  const scrollToLatest = (animated = true) => {
    atBottomRef.current = true;
    autoScrollUntilRef.current = Date.now() + 700;
    setShowJump(false);
    setUnseenReply(false);
    listRef.current?.scrollToEnd({ animated });
  };

  const onListScroll = (e) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    const fromBottom = contentSize.height - (contentOffset.y + layoutMeasurement.height);
    const atBottom = fromBottom < 120;
    // While the app scrolls down itself, the in-between positions are not the person scrolling away.
    if (!atBottom && Date.now() < autoScrollUntilRef.current) return;
    atBottomRef.current = atBottom;
    setShowJump((v) => (v === !atBottom ? v : !atBottom));
    if (atBottom) setUnseenReply(false);
  };

  const voice = useChatVoiceInput({
    onTranscript: (text) => setInput(text),
  });

  useEffect(() => {
    ImagePicker.requestCameraPermissionsAsync();
    ImagePicker.requestMediaLibraryPermissionsAsync();
  }, []);

  // Saved history (on this phone only), per signed-in person.
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [pastOpen, setPastOpen] = useState(false);
  const [pastChats, setPastChats] = useState([]);
  useEffect(() => {
    let alive = true;
    setHistoryLoaded(false);
    loadChat(uid).then((restored) => {
      if (!alive) return;
      if (restored.length > 1) {
        // Keep anything sent while history was loading (e.g. a message typed on Home).
        setMessages((prev) => (prev.length > 1 ? [...restored, ...prev.slice(1)] : restored));
      }
      setHistoryLoaded(true);
    });
    return () => {
      alive = false;
    };
  }, [uid]);

  useEffect(() => {
    // Save straight away: the app can be closed the moment a reply arrives.
    if (historyLoaded) saveChat(uid, messages);
  }, [messages, historyLoaded, uid]);

  useEffect(() => {
    const added = messages.length > lastCountRef.current;
    lastCountRef.current = messages.length;
    const last = messages[messages.length - 1];
    // They just sent something: always show it. A reply: follow it only if they were at the bottom.
    const follow = (added && last?.role === 'user') || atBottomRef.current;
    if (!follow) {
      if (added && last?.role === 'assistant') setUnseenReply(true);
      return undefined;
    }
    const timer = setTimeout(() => scrollToLatest(true), 100);
    return () => clearTimeout(timer);
  }, [messages, isLoading]);

  // Message typed on Home: send it once per navigation (sendId changes each time,
  // so it also works when the chat screen is already open).
  const sendId = route.params?.sendId || initialMessage;
  const hasHomeAttachment = !!route.params?.hasAttachment;
  useEffect(() => {
    if (!initialMessage || handledSendIdRef.current === sendId) return;
    if (hasHomeAttachment) {
      // Files come through the stash; let the user review them and press send.
      handledSendIdRef.current = sendId;
      setInput(initialMessage);
      return;
    }
    const t = setTimeout(() => {
      if (handledSendIdRef.current === sendId) return;
      handledSendIdRef.current = sendId;
      handleSendRef.current?.(initialMessage);
    }, 250);
    return () => clearTimeout(t);
  }, [sendId, initialMessage, hasHomeAttachment]);

  const historyForApi = () =>
    messagesRef.current
      // Leave out "I couldn't get a reply" notes and messages that failed to send.
      .filter((m) => (m.role === 'user' || m.role === 'assistant') && !m.error && m.status !== 'failed')
      .map((m) => ({ role: m.role, text: m.text }));

  const handleAttachPress = async () => {
    try {
      const picked = await pickChatAttachments();
      if (picked?.length) applyPickedAssets(picked);
    } catch (e) {
      Alert.alert('Error', 'Could not attach files. Please try again.');
    }
  };

  const applyPickedAssets = (assets) => {
    const next = [];
    for (const asset of assets) {
      if (!asset) continue;
      // Photos are resized when sent; only PDFs have the 8 MB limit.
      if (asset.type === 'pdf' && asset.size && asset.size > MAX_PDF_BYTES) {
        Alert.alert('File too large', `${asset.name || 'File'} is over 8 MB.`);
        continue;
      }
      next.push({
        type: asset.type,
        name: asset.name,
        uri: asset.uri,
        file: asset.file,
        mimeType:
          asset.mimeType ||
          (asset.type === 'pdf'
            ? 'application/pdf'
            : guessImageMimeType(asset.uri || asset.name)),
      });
    }
    if (next.length) setPendingAttachments((prev) => [...prev, ...next].slice(0, 6));
  };

  useEffect(() => {
    const stashed = takeStashedAttachments();
    // A photo taken just before Android closed the app in the background.
    const pendingPhoto = takePendingNativePhoto();
    if (pendingPhoto) stashed.push({ ...pendingPhoto, type: 'image' });
    if (stashed.length) applyPickedAssets(stashed);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once on mount
  }, []);

  const handleSend = async (overrideText, retryPayload = null) => {
    if (voice.isListening) voice.stop();
    const payload = retryPayload || {
      text: (typeof overrideText === 'string' ? overrideText : input).trim(),
      attachments: pendingAttachments,
    };
    const text = payload.text?.trim() || '';
    const attachmentsToSend = payload.attachments || [];
    if (!text && !attachmentsToSend.length) {
      Alert.alert('Empty message', 'Type a message or attach photos/PDFs.');
      return;
    }
    if (isLoading) return;

    // Small previews for the chat bubble and the saved history (full photos are too big to keep).
    const previewOf = async (a) => {
      if (a.type !== 'image') return a.uri;
      if (a.preview) return a.preview;
      const thumb = Platform.OS === 'web' ? await makeThumbnail(a.file || a.uri) : null;
      if (thumb) a.preview = thumb;
      return thumb || a.uri;
    };
    let attachmentMeta = null;
    if (attachmentsToSend.length === 1) {
      attachmentMeta = {
        type: attachmentsToSend[0].type,
        name: attachmentsToSend[0].name,
        uri: retryPayload ? undefined : await previewOf(attachmentsToSend[0]),
      };
    } else if (attachmentsToSend.length > 1) {
      const imgs = attachmentsToSend.filter((a) => a.type === 'image');
      attachmentMeta = {
        type: 'multi',
        name: `${attachmentsToSend.length} files`,
        count: attachmentsToSend.length,
        uris: retryPayload ? [] : (await Promise.all(imgs.map(previewOf))).filter(Boolean),
      };
    }

    const hasPdf = attachmentsToSend.some((a) => a.type === 'pdf');
    const defaultPrompt = hasPdf
      ? 'Please analyze these PDFs and images.'
      : attachmentsToSend.length > 1
        ? 'Please analyze these images.'
        : attachmentsToSend[0]?.type === 'pdf'
          ? 'Please analyze this PDF.'
          : 'Please analyze this image.';

    const userMessage = retryPayload?.messageId
      ? { id: retryPayload.messageId, text: text || defaultPrompt, role: 'user' }
      : createMessage('user', text || defaultPrompt, attachmentMeta, 'sending');
    const history = historyForApi();

    if (retryPayload?.messageId) {
      setMessages((prev) =>
        prev.map((m) => (m.id === retryPayload.messageId ? { ...m, status: 'sending' } : m))
      );
    } else {
      setMessages((prev) => [...prev, userMessage]);
      setInput('');
      setPendingAttachments([]);
    }

    setIsLoading(true);
    setTypingLabel(attachmentsToSend.length ? 'FOHA is looking at your file…' : 'FOHA is typing…');
    setFailedPayload(null);

    try {
      const apiAttachments = [];
      for (const att of attachmentsToSend) {
        const base64 = await attachmentToBase64(att);
        apiAttachments.push({ mimeType: att.mimeType, base64 });
      }

      if (text && text.length > 4) saveRecentChatTopic(text);

      const { reply, meta, actions } = await sendChatMessage({
        history,
        userText: userMessage.text,
        attachments: apiAttachments.length ? apiAttachments : null,
      });

      const msgId = retryPayload?.messageId || userMessage.id;
      setMessages((prev) => {
        const updated = prev.map((m) => (m.id === msgId ? { ...m, status: 'sent' } : m));
        return [...updated, { ...createMessage('assistant', reply, null, 'sent', actions?.length ? actions : null), lang: chatLang }];
      });
    } catch (e) {
      const msgId = retryPayload?.messageId || userMessage.id;
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId
            ? { ...m, status: 'failed' }
            : m
        )
      );
      setFailedPayload({
        messageId: msgId,
        text: userMessage.text,
        attachments: attachmentsToSend,
      });
      setMessages((prev) => [
        ...prev,
        createMessage(
          'assistant',
          chatErrorText(e)
        ),
      ].map((m, i, all) => (i === all.length - 1 ? { ...m, error: true } : m)));
    } finally {
      setIsLoading(false);
      setTypingLabel('');
    }
  };
  handleSendRef.current = handleSend;

  const startNewChat = async () => {
    const current = messagesRef.current;
    if (isWorthKeeping(current)) await archiveChat(uid, current);
    setMessages([welcomeMessage(firstName)]);
    setFailedPayload(null);
    await clearCurrentChat(uid);
  };

  const clearChat = () => {
    if (!isWorthKeeping(messagesRef.current)) return;
    Alert.alert('New conversation', 'Start a new chat? This one is kept under Past chats.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'New chat', onPress: () => startNewChat() },
    ]);
  };

  const openPastChats = async () => {
    setPastChats(await loadPastChats(uid));
    setPastOpen(true);
  };

  const openPastChat = async (id) => {
    if (isLoading) return;
    const current = messagesRef.current;
    const restored = await takePastChat(uid, id);
    if (!restored) return;
    if (isWorthKeeping(current)) await archiveChat(uid, current);
    setFailedPayload(null);
    setMessages(restored.length ? restored : [welcomeMessage(firstName)]);
    setPastOpen(false);
  };

  const removePastChat = async (id) => {
    await deletePastChat(uid, id);
    setPastChats(await loadPastChats(uid));
  };

  const runChip = (chip) => {
    if (chip.screen) {
      navigation.navigate(chip.screen, chip.params || {});
      return;
    }
    if (chip.prompt) handleSend(chip.prompt);
  };

  const runAction = (action) => {
    if (!action?.screen) return;
    navigation.navigate(action.screen, action.params || {});
  };

  const renderAttachmentPreview = (attachment, compact = false) => {
    if (!attachment) return null;
    if (attachment.type === 'multi' && attachment.uris?.length) {
      return (
        <View style={compact ? styles.pendingMulti : styles.multiBubble}>
          {attachment.uris.slice(0, 3).map((uri) => (
            <Image
              key={uri}
              source={{ uri }}
              style={compact ? styles.pendingThumbSmall : styles.bubbleThumbSmall}
              resizeMode="cover"
            />
          ))}
          {attachment.uris.length > 3 ? (
            <Text style={styles.multiCount}>+{attachment.uris.length - 3}</Text>
          ) : null}
        </View>
      );
    }
    if (attachment.type === 'image' && attachment.uri) {
      return (
        <Image
          source={{ uri: attachment.uri }}
          style={compact ? styles.pendingThumb : styles.bubbleImage}
          resizeMode="cover"
        />
      );
    }
    return (
      <View style={styles.pdfChip}>
        <MaterialCommunityIcons
          name={attachment.type === 'pdf' ? 'file-pdf-box' : attachment.type === 'image' ? 'image-outline' : 'paperclip'}
          size={20}
          color={med.primary}
        />
        <Text style={styles.pdfName} numberOfLines={1}>
          {attachment.name}
        </Text>
      </View>
    );
  };

  const renderMessage = ({ item }) => {
    const isUser = item.role === 'user';
    return (
      <View
        style={[
          styles.messageRow,
          isUser ? styles.rowUser : styles.rowAssistant,
          { maxWidth: r.messageMaxWidth },
        ]}
      >
        {!isUser && (
          <View style={styles.avatarBot}>
            <MaterialCommunityIcons name="robot-happy-outline" size={18} color={med.primary} />
          </View>
        )}
        <View style={[styles.bubble, isUser ? styles.bubbleUser : styles.bubbleAssistant]}>
          {renderAttachmentPreview(item.attachment)}
          <Text style={[styles.bubbleText, isUser && styles.bubbleTextUser]}>{item.text}</Text>
          {!isUser && item.actions?.length > 0 ? (
            <View style={styles.actionRow}>
              {item.actions.map((action) => (
                <TouchableOpacity
                  key={action.id || action.label}
                  style={styles.actionChip}
                  onPress={() => runAction(action)}
                >
                  <Text style={styles.actionChipText}>{action.label}</Text>
                </TouchableOpacity>
              ))}
            </View>
          ) : null}
          {!isUser && item.text && item.role === 'assistant' ? (() => {
            const lang = item.lang || chatLang;
            if (isGhanaLang(lang)) {
              if (!ghanaVoice || Platform.OS !== 'web') return null;
              return <ListenButton id={item.id} text={item.text} lang={lang} label={`Listen in ${languageById(lang).name}`} />;
            }
            return <ListenButton id={item.id} text={item.text} lang={lang} />;
          })() : null}
          {isUser && item.status === 'failed' ? (
            <TouchableOpacity
              style={styles.retryBtn}
              onPress={() =>
                failedPayload &&
                handleSend(null, {
                  messageId: item.id,
                  text: item.text,
                  attachments: failedPayload.attachments,
                })
              }
            >
              <Text style={styles.retryText}>Retry send</Text>
            </TouchableOpacity>
          ) : null}
          {isUser && item.status === 'sending' ? (
            <Text style={styles.statusText}>Sending…</Text>
          ) : null}
        </View>
      </View>
    );
  };

  return (
    <View style={styles.root}>
      <LinearGradient colors={[med.bg, med.bgGradientEnd]} style={StyleSheet.absoluteFill} />
      <SafeAreaView style={styles.safe} edges={['top']}>
        <View style={styles.header}>
          <TouchableOpacity onPress={() => navigation.goBack()} style={styles.headerBtn}>
            <Ionicons name="arrow-back" size={24} color={med.text} />
          </TouchableOpacity>
          <View style={styles.headerCenter}>
            <Text style={styles.headerTitle}>Smart Health Chat</Text>
            <LanguageButton
              compact
              prefix="Replies in "
              style={{ marginTop: 3 }}
              onChanged={(id) => {
                const l = languageById(id);
                const note =
                  id === 'auto'
                    ? `Okay! I'll reply in whatever language you write in.`
                    : `Okay! I'll reply in ${l.name} from now on. You can type in ${l.name} or English.`;
                setMessages((prev) => [...prev, { id: `lang-${Date.now()}`, role: 'assistant', text: note, lang: 'en' }]);
              }}
            />
          </View>
          <ThemeToggleButton compact style={{ marginRight: 4 }} />
          <TouchableOpacity onPress={openPastChats} style={styles.headerBtn} accessibilityLabel="Past chats">
            <Ionicons name="time-outline" size={22} color={med.textMuted} />
          </TouchableOpacity>
          <TouchableOpacity onPress={clearChat} style={styles.headerBtn} accessibilityLabel="New chat">
            <Ionicons name="refresh-outline" size={22} color={med.textMuted} />
          </TouchableOpacity>
          <TouchableOpacity onPress={() => navigation.navigate('MedicalHome')} style={styles.headerBtn}>
            <Ionicons name="home-outline" size={22} color={med.textMuted} />
          </TouchableOpacity>
        </View>

        <KeyboardAvoidingView
          style={styles.flex}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          keyboardVerticalOffset={Platform.OS === 'ios' ? 4 : 0}
        >
          <ResponsiveContainer maxWidth={r.contentMaxWidth} style={styles.flex}>
            <View style={styles.flex}>
            <FlatList
              ref={listRef}
              data={messages}
              keyExtractor={(item) => item.id}
              renderItem={renderMessage}
              contentContainerStyle={[
                styles.list,
                { paddingHorizontal: r.horizontalPadding },
              ]}
              onScroll={onListScroll}
              scrollEventThrottle={32}
              onContentSizeChange={() => {
                if (atBottomRef.current) {
                  autoScrollUntilRef.current = Date.now() + 700;
                  listRef.current?.scrollToEnd({ animated: false });
                }
              }}
            />

            {showJump && (
              <TouchableOpacity
                style={styles.jumpBtn}
                onPress={() => scrollToLatest(true)}
                accessibilityLabel={unseenReply ? 'New reply: go to the latest message' : 'Go to the latest message'}
              >
                <Ionicons name="arrow-down" size={16} color="#fff" />
                <Text style={styles.jumpText}>{unseenReply ? 'New reply' : 'Latest'}</Text>
              </TouchableOpacity>
            )}
            </View>

            {isLoading && (
              <View style={[styles.typing, { paddingHorizontal: r.horizontalPadding }]}>
                <View style={styles.typingRow}>
                  <LogoLoader size={22} ring={false} style={{ marginRight: 8 }} />
                  <Text style={styles.typingText}>{typingLabel || 'FOHA is thinking…'}</Text>
                </View>
              </View>
            )}

            {pendingAttachments.length > 0 && (
              <View style={[styles.pendingBar, { marginHorizontal: r.horizontalPadding }]}>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.pendingScroll}>
                  {pendingAttachments.map((att, idx) => (
                    <View key={`${att.uri}-${idx}`} style={styles.pendingItem}>
                      {renderAttachmentPreview(att, true)}
                    </View>
                  ))}
                </ScrollView>
                <TouchableOpacity onPress={() => setPendingAttachments([])}>
                  <Ionicons name="close-circle" size={24} color={med.textMuted} />
                </TouchableOpacity>
              </View>
            )}

            {!messages.some((m) => m.role === 'user') && (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={[styles.chipsScroll, { marginHorizontal: r.horizontalPadding }]}
              contentContainerStyle={styles.chipsContent}
            >
              {SUGGESTION_CHIPS.map((chip) => (
                <TouchableOpacity
                  key={chip.id}
                  style={styles.chip}
                  onPress={() => runChip(chip)}
                  disabled={isLoading}
                >
                  <Text style={styles.chipText}>{chip.label}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
            )}

            <View style={{ paddingHorizontal: r.horizontalPadding }}>
              <ChatInputBar
                value={input}
                onChangeText={setInput}
                onSend={() => handleSend()}
                onAttach={handleAttachPress}
                onMic={() => voice.toggle()}
                isListening={voice.isListening}
                isTranscribing={voice.isTranscribing}
                isLoading={isLoading}
              />
            </View>

            {r.showBottomNav && (
              <AppBottomNav
                active="chat"
                onChat={() => {}}
                onVoice={() => navigation.navigate('MedicalVoiceAgent')}
                onRecords={() => navigation.navigate('MedicalHome')}
              />
            )}
          </ResponsiveContainer>
        </KeyboardAvoidingView>

      </SafeAreaView>

      <Modal visible={pastOpen} transparent animationType="fade" onRequestClose={() => setPastOpen(false)}>
        <View style={styles.pastBackdrop}>
          <View style={styles.pastCard}>
            <View style={styles.pastHead}>
              <Text style={styles.pastTitle}>Past chats</Text>
              <TouchableOpacity onPress={() => setPastOpen(false)} accessibilityLabel="Close">
                <Ionicons name="close" size={24} color={med.textMuted} />
              </TouchableOpacity>
            </View>
            <Text style={styles.pastNote}>Saved on this phone only. Tap a chat to continue it.</Text>
            {pastChats.length === 0 ? (
              <Text style={styles.pastEmpty}>No past chats yet. When you start a new chat, the old one is kept here.</Text>
            ) : (
              <ScrollView style={{ maxHeight: 420 }}>
                {pastChats.map((c) => (
                  <View key={c.id} style={styles.pastRow}>
                    <TouchableOpacity style={{ flex: 1 }} onPress={() => openPastChat(c.id)}>
                      <Text style={styles.pastRowTitle} numberOfLines={2}>{c.title}</Text>
                      <Text style={styles.pastRowMeta}>
                        {formatPastDate(c.updatedAt)} · {c.count} messages
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={() => removePastChat(c.id)}
                      style={styles.pastDelete}
                      accessibilityLabel="Delete this chat"
                    >
                      <Ionicons name="trash-outline" size={20} color={med.textMuted} />
                    </TouchableOpacity>
                  </View>
                ))}
              </ScrollView>
            )}
          </View>
        </View>
      </Modal>
    </View>
  );
}

function formatPastDate(iso) {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) +
    ' ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

/** What to tell the person when a reply could not be fetched. */
function chatErrorText(e) {
  const retry = 'Tap “Retry send” on your message to try again.';
  if (e?.code === 'AI_UNAVAILABLE' || e?.code === 'CHAT_TIMEOUT') return `${e.message} ${retry}`;
  if (e?.code === 'UNAUTHORIZED') {
    return `The app could not connect securely to eHealth AI. Close and reopen the app (or refresh the page), then ${retry.charAt(0).toLowerCase()}${retry.slice(1)}`;
  }
  if (e?.code === 'INVALID_TOKEN' || e?.code === 'AUTH_REQUIRED') {
    return 'Your sign-in has expired. Please sign out and sign in again, then send your message again.';
  }
  if (e?.code === 'INSUFFICIENT_POINTS') return e.message;
  return `I couldn't get a reply (${e?.message || 'network error'}). ${retry}`;
}

const createStyles = (med) =>
  StyleSheet.create({
  root: { flex: 1 },
  safe: { flex: 1 },
  flex: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: med.cardBorder,
  },
  headerBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  pastBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center', padding: 16 },
  pastCard: { width: '100%', maxWidth: 480, backgroundColor: med.surface, borderRadius: 18, padding: 18 },
  pastHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  pastTitle: { fontSize: 18, fontWeight: '700', color: med.text },
  pastNote: { fontSize: 13, color: med.textMuted, marginTop: 4, marginBottom: 10 },
  pastEmpty: { fontSize: 14, color: med.textMuted, paddingVertical: 18, lineHeight: 20 },
  pastRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 12, borderTopWidth: 1, borderTopColor: med.cardBorder },
  pastRowTitle: { fontSize: 15, fontWeight: '600', color: med.text },
  pastRowMeta: { fontSize: 12, color: med.textMuted, marginTop: 3 },
  pastDelete: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  headerCenter: { flex: 1, alignItems: 'center' },
  headerTitle: { fontSize: 17, fontWeight: '700', color: med.text },
  onlineRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 },
  onlineDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: med.success },
  onlineLabel: { fontSize: 11, color: med.success },
  list: { paddingVertical: 16, paddingBottom: 8 },
  jumpBtn: {
    position: 'absolute',
    right: 16,
    bottom: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: 20,
    backgroundColor: med.primary,
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
  },
  jumpText: { color: '#fff', fontWeight: '700', fontSize: 13 },
  messageRow: { flexDirection: 'row', marginBottom: 14, width: '100%' },
  rowUser: { alignSelf: 'flex-end' },
  rowAssistant: { alignSelf: 'flex-start' },
  avatarBot: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: med.surface,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 8,
    marginTop: 4,
  },
  bubble: {
    borderRadius: 18,
    padding: 14,
    maxWidth: '100%',
    flexShrink: 1,
  },
  bubbleUser: {
    backgroundColor: med.primary,
    borderBottomRightRadius: 4,
  },
  bubbleAssistant: {
    backgroundColor: med.surface,
    borderWidth: 1,
    borderColor: med.cardBorder,
    borderBottomLeftRadius: 4,
    flex: 1,
  },
  bubbleText: { fontSize: 15, lineHeight: 22, color: med.text },
  bubbleTextUser: { color: '#fff' },
  bubbleImage: { width: 200, height: 130, borderRadius: 10, marginBottom: 8 },
  pdfChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 8,
    padding: 8,
    backgroundColor: 'rgba(59,130,246,0.12)',
    borderRadius: 8,
  },
  pdfName: { color: med.text, fontSize: 13, flex: 1 },
  typing: { paddingHorizontal: 20, paddingBottom: 6 },
  typingRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  typingDots: { flexDirection: 'row', gap: 4 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: med.primary, opacity: 0.5 },
  dot1: { opacity: 1 },
  dot2: { opacity: 0.7 },
  dot3: { opacity: 0.4 },
  typingText: { color: med.textMuted, fontSize: 13, fontStyle: 'italic', flex: 1 },
  retryBtn: { marginTop: 8, alignSelf: 'flex-start' },
  retryText: { color: '#fff', fontSize: 12, fontWeight: '700', textDecorationLine: 'underline' },
  statusText: { color: 'rgba(255,255,255,0.75)', fontSize: 11, marginTop: 4 },
  chipsScroll: { maxHeight: 44, marginBottom: 6 },
  chipsContent: { gap: 8, paddingVertical: 4 },
  chip: {
    backgroundColor: med.surface,
    borderWidth: 1,
    borderColor: med.cardBorder,
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 8,
    marginRight: 8,
  },
  chipText: { color: med.primary, fontSize: 13, fontWeight: '600' },
  actionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  actionChip: {
    backgroundColor: med.primary,
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  actionChipText: { color: '#fff', fontSize: 12, fontWeight: '700' },
  pendingBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginHorizontal: 16,
    marginBottom: 6,
    padding: 10,
    backgroundColor: med.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: med.cardBorder,
  },
  pendingThumb: { width: 48, height: 48, borderRadius: 8 },
  pendingScroll: { flex: 1, marginRight: 8 },
  pendingItem: { marginRight: 8 },
  pendingThumbSmall: { width: 44, height: 44, borderRadius: 8 },
  bubbleThumbSmall: { width: 56, height: 56, borderRadius: 8, marginBottom: 6, marginRight: 6 },
  pendingMulti: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  multiBubble: { flexDirection: 'row', flexWrap: 'wrap', marginBottom: 8 },
  multiCount: { color: med.textMuted, fontSize: 12, alignSelf: 'center' },
});
