import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  Archive,
  ArrowLeft,
  ArrowUpRight,
  Bell,
  Check,
  ChevronDown,
  CircleHelp,
  ContactRound,
  Eye,
  EyeOff,
  FileText,
  Image as ImageIcon,
  LockKeyhole,
  Mail,
  LogOut,
  Mic,
  MessageCircle,
  MoreHorizontal,
  Pause,
  Paperclip,
  PanelLeftClose,
  Play,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  Send,
  Settings,
  ShieldCheck,
  Smile,
  SmilePlus,
  Square,
  Star,
  UsersRound,
  WifiOff,
  Video,
  X
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import EmojiPicker from "emoji-picker-react";
import { decodeOpusMessage, MAX_VOICE_NOTE_BYTES, prepareWhatsAppVoiceNote } from "./audio-codecs.js";
import AdminDashboard from "./AdminDashboard.js";
import RoleDashboard from "./RoleDashboard.js";

type IntegrationStatus = {
  provider: string;
  configuration: "configured" | "not_configured";
  onboarding: string;
  embeddedSignupConfigured: boolean;
  personalQrEnabled: boolean;
  capabilityNotes: string[];
};

type WhatsAppAccount = {
  id: string;
  accountType: "BUSINESS_APP_COEXISTENCE" | "CLOUD_API" | "PERSONAL_WHATSAPP_UNOFFICIAL";
  status: string;
  phoneNumber: string | null;
  profileName: string | null;
  historyIsPartial: boolean;
  messageHistoryConsentAt?: string | null;
  contactsConsentGrantedAt?: string | null;
  synchronizationLogs?: Array<{
    id?: string;
    kind: string;
    state: string;
    isPartial: boolean;
    errorCode?: string | null;
  }>;
};

type SyncedContact = {
  id: string;
  displayName: string | null;
  phoneNumber: string | null;
  profilePictureUrl: string | null;
  isInAddressBook: boolean;
  whatsappAccount: {
    id: string;
    accountType: WhatsAppAccount["accountType"];
    profileName: string | null;
    phoneNumber: string | null;
  };
};

type ContactsResponse = {
  contacts: SyncedContact[];
  nextCursor: string | null;
  error?: { message?: string };
};

type ConversationSummary = {
  id: string;
  whatsappAccountId: string;
  type: "DIRECT" | "GROUP";
  lastMessageAt: string | null;
  unreadCount: number;
  isPinned: boolean;
  group: { id: string; name: string | null } | null;
  contact: Pick<SyncedContact, "id" | "displayName" | "phoneNumber" | "profilePictureUrl"> | null;
  whatsappAccount: Pick<WhatsAppAccount, "id" | "profileName" | "phoneNumber" | "status">;
  messages: Array<Pick<ChatMessage, "body" | "type" | "direction" | "sentAt">>;
};

type ChatMessage = {
  id: string;
  direction: "INBOUND" | "OUTBOUND";
  type: string;
  body: string | null;
  senderName: string | null;
  sentAt: string;
  providerErrorCode: string | null;
  reactions: Array<{ emoji: string; count: number; reactedByMe: boolean }>;
  deliveryStatuses: Array<{ state: string }>;
  attachments: Array<{ fileName: string | null; mimeType: string | null; mediaAvailable: boolean; mediaVersion: string | null }>;
};

const MESSAGE_REACTION_EMOJIS = ["👍", "❤️", "😂", "😮", "😢", "🙏"] as const;

type ActiveConversation = {
  id: string;
  accountId: string;
  type: "DIRECT" | "GROUP";
  isPinned: boolean;
  contactId: string;
  displayName: string | null;
  phoneNumber: string;
  profilePictureUrl: string | null;
};

type ConversationMessagesResponse = {
  messages: ChatMessage[];
  nextCursor: string | null;
  error?: { message?: string };
};

type ConversationListResponse = {
  conversations: ConversationSummary[];
  error?: { message?: string };
};

type OpenConversationResponse = {
  conversation?: { id: string; isPinned: boolean };
  contact?: {
    id: string;
    displayName: string | null;
    phoneNumber: string;
    profilePictureUrl: string | null;
  };
  error?: { message?: string };
};

type SendMessageResponse = {
  messageId?: string;
  conversationId?: string;
  sentAt?: string;
  status?: string;
  error?: { message?: string };
};

type ConfirmedSendMessage = {
  messageId: string;
  conversationId: string;
  sentAt: string;
  status: "SENT";
};

const MAX_CHAT_ATTACHMENT_BYTES = MAX_VOICE_NOTE_BYTES;
const CHAT_IMAGE_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp"
];
const CHAT_VIDEO_MIME_TYPES = [
  "video/mp4",
  "video/3gpp"
];
const CHAT_AUDIO_MIME_TYPES = [
  "audio/ogg",
  "audio/webm",
  "audio/mp4"
];
const CHAT_DOCUMENT_MIME_TYPES = [
  "application/pdf",
  "text/plain",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation"
];
const CHAT_ATTACHMENT_MIME_TYPES = [
  ...CHAT_IMAGE_MIME_TYPES,
  ...CHAT_VIDEO_MIME_TYPES,
  ...CHAT_AUDIO_MIME_TYPES,
  ...CHAT_DOCUMENT_MIME_TYPES
];

function isSupportedChatAttachment(file: File): boolean {
  const mimeType = file.type.toLowerCase().split(";", 1)[0]?.trim() ?? "";
  return file.size > 0
    && file.size <= MAX_CHAT_ATTACHMENT_BYTES
    && CHAT_ATTACHMENT_MIME_TYPES.includes(mimeType);
}

async function readApiJson<T>(response: Response): Promise<T> {
  try {
    return await response.json() as T;
  } catch {
    throw new Error("The contact service returned an invalid response. Refresh and try again.");
  }
}

async function sendPersonalTextMessage(
  accountId: string,
  recipientNumber: string,
  body: string,
  clientRequestId: string,
  csrfToken: string
): Promise<ConfirmedSendMessage> {
  let response: Response;
  try {
    response = await fetch(`/api/accounts/${encodeURIComponent(accountId)}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
      body: JSON.stringify({ clientRequestId, recipientNumber, body })
    });
  } catch {
    throw new Error("Could not reach the messaging service. Check WhatsApp before retrying.");
  }

  let result: SendMessageResponse;
  try {
    result = await response.json() as SendMessageResponse;
  } catch {
    throw new Error("The messaging service response could not be read. Check WhatsApp before retrying.");
  }
  if (!response.ok || result.status !== "SENT" || !result.messageId || !result.conversationId || !result.sentAt) {
    throw new Error(result.error?.message ?? "Could not confirm the message send.");
  }
  return {
    messageId: result.messageId,
    conversationId: result.conversationId,
    sentAt: result.sentAt,
    status: "SENT"
  };
}

async function sendPersonalGroupTextMessage(
  accountId: string,
  conversationId: string,
  body: string,
  clientRequestId: string,
  csrfToken: string
): Promise<ConfirmedSendMessage> {
  let response: Response;
  try {
    response = await fetch(
      `/api/accounts/${encodeURIComponent(accountId)}/conversations/${encodeURIComponent(conversationId)}/messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({ clientRequestId, body })
      }
    );
  } catch {
    throw new Error("Could not reach the messaging service. Check the WhatsApp group before retrying.");
  }

  let result: SendMessageResponse;
  try {
    result = await response.json() as SendMessageResponse;
  } catch {
    throw new Error("The messaging service response could not be read. Check the WhatsApp group before retrying.");
  }
  if (!response.ok || result.status !== "SENT" || !result.messageId || !result.conversationId || !result.sentAt) {
    throw new Error(result.error?.message ?? "Could not confirm the group message send.");
  }
  return {
    messageId: result.messageId,
    conversationId: result.conversationId,
    sentAt: result.sentAt,
    status: "SENT"
  };
}

async function sendMediaUpload(
  endpoint: string,
  recipientNumber: string | null,
  file: File,
  caption: string,
  clientRequestId: string,
  csrfToken: string
): Promise<ConfirmedSendMessage> {
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/octet-stream",
        "x-csrf-token": csrfToken,
        "x-client-request-id": clientRequestId,
        ...(recipientNumber ? { "x-recipient-number": recipientNumber } : {}),
        "x-media-mime-type": file.type,
        "x-media-caption": encodeURIComponent(caption),
        "x-file-name": encodeURIComponent(file.name)
      },
      body: file
    });
  } catch {
    throw new Error("Could not reach the messaging service. Check WhatsApp before retrying.");
  }

  let result: SendMessageResponse;
  try {
    result = await response.json() as SendMessageResponse;
  } catch {
    throw new Error("The messaging service response could not be read. Check WhatsApp before retrying.");
  }
  if (!response.ok || result.status !== "SENT" || !result.messageId || !result.conversationId || !result.sentAt) {
    throw new Error(result.error?.message ?? "Could not confirm the media send.");
  }
  return {
    messageId: result.messageId,
    conversationId: result.conversationId,
    sentAt: result.sentAt,
    status: "SENT"
  };
}

async function sendPersonalMediaMessage(
  accountId: string,
  recipientNumber: string,
  file: File,
  caption: string,
  clientRequestId: string,
  csrfToken: string
): Promise<ConfirmedSendMessage> {
  return sendMediaUpload(
    `/api/accounts/${encodeURIComponent(accountId)}/messages/media`,
    recipientNumber,
    file,
    caption,
    clientRequestId,
    csrfToken
  );
}

async function sendPersonalGroupMediaMessage(
  accountId: string,
  conversationId: string,
  file: File,
  caption: string,
  clientRequestId: string,
  csrfToken: string
): Promise<ConfirmedSendMessage> {
  return sendMediaUpload(
    `/api/accounts/${encodeURIComponent(accountId)}/conversations/${encodeURIComponent(conversationId)}/messages/media`,
    null,
    file,
    caption,
    clientRequestId,
    csrfToken
  );
}

function formatMessageTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ""
    : new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(date);
}

function formatMessageDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ""
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(date);
}

function getConversationTitle(conversation: ConversationSummary): string {
  return conversation.type === "GROUP"
    ? conversation.group?.name ?? "WhatsApp group"
    : conversation.contact?.displayName ?? conversation.contact?.phoneNumber ?? "WhatsApp contact";
}

function getConversationPreview(conversation: ConversationSummary): string {
  const latest = conversation.messages[0];
  if (latest?.body) return latest.body;
  if (latest && latest.type !== "TEXT") return getMessageTypeLabel(latest.type);
  return conversation.type === "GROUP" ? "Group chat · history may be partial" : "No message preview";
}

function getMessageTypeLabel(type: string): string {
  switch (type) {
    case "IMAGE": return "Image";
    case "VIDEO": return "Video";
    case "AUDIO": return "Audio";
    case "DOCUMENT": return "Document";
    case "STICKER": return "Sticker";
    case "LOCATION": return "Location";
    case "INTERACTIVE": return "Interactive message";
    default: return "Unsupported message";
  }
}

function formatAudioTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = Math.floor(seconds % 60).toString().padStart(2, "0");
  return `${minutes}:${remainingSeconds}`;
}

function AudioMessagePlayer({
  src,
  mimeType,
  onError
}: {
  src: string;
  mimeType: string | null;
  onError: () => void;
}) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioBufferRef = useRef<AudioBuffer | null>(null);
  const sourceNodeRef = useRef<AudioBufferSourceNode | null>(null);
  const playbackOffsetRef = useRef(0);
  const playbackStartedAtRef = useRef(0);
  const loadGenerationRef = useRef(0);

  const mimeEssence = mimeType?.toLowerCase().split(";", 1)[0]?.trim();
  const usesOpusDecoder = !mimeEssence || mimeEssence === "audio/ogg" || mimeEssence === "audio/webm";

  useEffect(() => {
    if (!isPlaying) return;
    const timer = window.setInterval(() => {
      const context = audioContextRef.current;
      const buffer = audioBufferRef.current;
      if (!context || !buffer) return;
      setCurrentTime(Math.min(
        buffer.duration,
        playbackOffsetRef.current + context.currentTime - playbackStartedAtRef.current
      ));
    }, 100);
    return () => window.clearInterval(timer);
  }, [isPlaying]);

  useEffect(() => () => {
    loadGenerationRef.current += 1;
    const source = sourceNodeRef.current;
    sourceNodeRef.current = null;
    source?.stop();
    void audioContextRef.current?.close();
  }, []);

  function startPlayback(offset: number) {
    const context = audioContextRef.current;
    const buffer = audioBufferRef.current;
    if (!context || !buffer) return;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    source.onended = () => {
      if (sourceNodeRef.current !== source) return;
      sourceNodeRef.current = null;
      playbackOffsetRef.current = 0;
      setCurrentTime(buffer.duration);
      setIsPlaying(false);
    };
    playbackOffsetRef.current = offset;
    playbackStartedAtRef.current = context.currentTime;
    sourceNodeRef.current = source;
    source.start(0, offset);
    setCurrentTime(offset);
    setIsPlaying(true);
  }

  async function togglePlayback() {
    if (isPlaying) {
      const context = audioContextRef.current;
      const buffer = audioBufferRef.current;
      const source = sourceNodeRef.current;
      const offset = context && buffer
        ? Math.min(buffer.duration, playbackOffsetRef.current + context.currentTime - playbackStartedAtRef.current)
        : playbackOffsetRef.current;
      sourceNodeRef.current = null;
      source?.stop();
      playbackOffsetRef.current = offset;
      setCurrentTime(offset);
      setIsPlaying(false);
      return;
    }

    setIsLoading(true);
    const generation = ++loadGenerationRef.current;
    try {
      const context = audioContextRef.current ?? new AudioContext();
      audioContextRef.current = context;
      await context.resume();
      if (!audioBufferRef.current) {
        const decoded = await decodeOpusMessage(src, mimeType);
        if (generation !== loadGenerationRef.current) return;
        const frameCount = decoded.channelData[0]?.length ?? 0;
        if (!frameCount || !decoded.sampleRate) throw new Error("The audio message contains no playable sound.");
        const buffer = context.createBuffer(decoded.channelData.length, frameCount, decoded.sampleRate);
        decoded.channelData.forEach((channel, index) => {
          buffer.getChannelData(index).set(channel.subarray(0, frameCount));
        });
        audioBufferRef.current = buffer;
        setDuration(buffer.duration);
      }
      if (generation === loadGenerationRef.current) {
        startPlayback(Math.min(playbackOffsetRef.current, audioBufferRef.current?.duration ?? 0));
      }
    } catch {
      if (generation === loadGenerationRef.current) onError();
    } finally {
      if (generation === loadGenerationRef.current) setIsLoading(false);
    }
  }

  if (!usesOpusDecoder) {
    return <audio className="audio-message-native" src={src} controls preload="metadata" onError={onError} />;
  }

  return (
    <div className="audio-message-player">
      <button
        className="audio-message-play"
        type="button"
        aria-label={isLoading ? "Loading audio message" : isPlaying ? "Pause audio message" : "Play audio message"}
        onClick={() => void togglePlayback()}
        disabled={isLoading}
      >
        {isPlaying ? <Pause size={15} fill="currentColor" /> : <Play size={15} fill="currentColor" />}
      </button>
      <div className="audio-message-track">
        <input
          type="range"
          min={0}
          max={Math.max(duration, 0.1)}
          step={0.1}
          value={Math.min(currentTime, duration)}
          aria-label="Seek audio message"
          disabled={!duration}
          onChange={(event) => {
            const offset = Number(event.currentTarget.value);
            const source = sourceNodeRef.current;
            sourceNodeRef.current = null;
            source?.stop();
            playbackOffsetRef.current = offset;
            if (isPlaying) startPlayback(offset);
            else setCurrentTime(offset);
          }}
        />
        <span>{formatAudioTime(currentTime)} / {formatAudioTime(duration)}</span>
      </div>
    </div>
  );
}

function MessageMediaPreview({
  accountId,
  messageId,
  direction,
  type,
  attachment,
  onRequestMedia
}: {
  accountId: string;
  messageId: string;
  direction: "INBOUND" | "OUTBOUND";
  type: string;
  attachment: ChatMessage["attachments"][number];
  onRequestMedia: (accountId: string, messageId: string) => Promise<void>;
}) {
  const [loadError, setLoadError] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [requestBusy, setRequestBusy] = useState(false);
  const [requestNotice, setRequestNotice] = useState<string | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const handleRequestMedia = async () => {
    setRequestBusy(true);
    setRequestNotice(null);
    setRequestError(null);
    try {
      await onRequestMedia(accountId, messageId);
      setRequestNotice("Resend requested. Relay will retry automatically when WhatsApp provides an updated copy.");
    } catch (error) {
      setRequestError(error instanceof Error ? error.message : "Could not request this media.");
    } finally {
      setRequestBusy(false);
    }
  };

  if (!attachment.mediaAvailable) {
    if (direction === "OUTBOUND") {
      return <p className="media-preview-sent-fallback">{attachment.fileName ?? `${getMessageTypeLabel(type)} sent`}</p>;
    }
    return (
      <div className="media-preview-unavailable">
        <p className="media-preview-notice">This message has no saved media reference.</p>
        <button className="media-preview-retry" type="button" disabled={requestBusy} onClick={() => void handleRequestMedia()}>
          {requestBusy ? "Requesting…" : "Ask WhatsApp to resend"}
        </button>
        {requestNotice && <p className="media-preview-notice" role="status">{requestNotice}</p>}
        {requestError && <p className="media-preview-notice" role="alert">{requestError}</p>}
      </div>
    );
  }
  if (loadError) {
    return (
      <div className="media-preview-unavailable">
        <p className="media-preview-notice">This media could not be loaded. Check that WhatsApp is connected, then retry or request a fresh copy.</p>
        <div className="media-preview-actions">
          <button
            className="media-preview-retry"
            type="button"
            onClick={() => {
              setLoadError(false);
              setLoadAttempt((attempt) => attempt + 1);
            }}
          >
            Retry loading
          </button>
          <button className="media-preview-retry" type="button" disabled={requestBusy} onClick={() => void handleRequestMedia()}>
            {requestBusy ? "Requesting…" : "Ask WhatsApp to resend"}
          </button>
        </div>
        {requestNotice && <p className="media-preview-notice" role="status">{requestNotice}</p>}
        {requestError && <p className="media-preview-notice" role="alert">{requestError}</p>}
      </div>
    );
  }

  const mediaUrl = `/api/accounts/${encodeURIComponent(accountId)}/messages/${encodeURIComponent(messageId)}/media?retry=${loadAttempt}`;
  const downloadUrl = `${mediaUrl}&download=1`;
  const handleError = () => setLoadError(true);
  if (type === "IMAGE" || type === "STICKER") {
    return (
      <>
        <img className="message-media-image" src={mediaUrl} alt={attachment.fileName ?? "WhatsApp image"} loading="lazy" onError={handleError} />
        <a className="message-media-download" href={downloadUrl} download>Download image</a>
      </>
    );
  }
  if (type === "VIDEO") {
    return (
      <>
        <video className="message-media-video" src={mediaUrl} controls playsInline preload="metadata" onError={handleError} />
        <a className="message-media-download" href={downloadUrl} download>Download video</a>
      </>
    );
  }
  if (type === "AUDIO") {
    return (
      <>
        <AudioMessagePlayer src={mediaUrl} mimeType={attachment.mimeType} onError={handleError} />
        <a className="message-media-download" href={downloadUrl} download>Download audio</a>
      </>
    );
  }
  if (type === "DOCUMENT") {
    return (
      <a className="message-media-download" href={downloadUrl} download>
        {attachment.fileName ?? "Download attachment"}
      </a>
    );
  }
  return null;
}

type PersonalConnectionState = {
  status: "connecting" | "qr" | "connected" | "session_expired" | "error";
  qr?: string;
  qrExpiresAt?: string;
  phoneNumber?: string;
  profileName?: string;
  message?: string;
};

type AppUser = {
  id: string;
  email: string;
  role: "USER";
} | {
  id: string;
  email: string;
  role: "ADMIN";
} | {
  id: string;
  email: string;
  role: "SUPER_ADMIN";
};

type UserScannerStats = {
  scannerLimit: number;
  usedScanners: number;
  availableScanners: number;
};

type ScannerAllocationEvent = {
  action: "assigned" | "released";
  scannerLimit: number;
  message: string;
};

function workspacePathForRole(role: AppUser["role"]): string {
  if (role === "SUPER_ADMIN") return "/super-admin";
  if (role === "ADMIN") return "/admin";
  return "/user";
}

type QuickReplyTemplate = {
  id: string;
  name: string;
  body: string;
  updatedAt: string;
};

async function fetchQuickReplyTemplates(signal?: AbortSignal): Promise<QuickReplyTemplate[]> {
  const response = await fetch("/api/user/templates", signal ? { signal } : undefined);
  const result = await response.json() as { templates?: QuickReplyTemplate[]; error?: { message?: string } };
  if (!response.ok) throw new Error(result.error?.message ?? "Could not load company quick replies.");
  return result.templates ?? [];
}

type AuthResponse = {
  user?: AppUser;
  csrfToken?: string;
  error?: { code?: string; message?: string; reconnectUrl?: string };
};

type FacebookSdk = {
  init(options: { appId: string; version: string; xfbml: boolean; autoLogAppEvents: boolean }): void;
  login(
    callback: (response: { authResponse?: { code?: string } }) => void,
    options: {
      config_id: string;
      response_type: "code";
      override_default_response_type: true;
      extras: { setup: Record<string, never>; sessionInfoVersion: "3" };
    }
  ): void;
};

declare global {
  interface Window {
    FB?: FacebookSdk;
    fbAsyncInit?: () => void;
  }
}

function loadFacebookSdk(appId: string, version: string): Promise<FacebookSdk> {
  if (window.FB) {
    window.FB.init({ appId, version, xfbml: false, autoLogAppEvents: false });
    return Promise.resolve(window.FB);
  }

  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(
      () => reject(new Error("Meta's sign-in service did not load in time.")),
      20_000
    );
    window.fbAsyncInit = () => {
      window.clearTimeout(timeout);
      if (!window.FB) {
        reject(new Error("Meta's sign-in service did not initialize."));
        return;
      }
      window.FB.init({ appId, version, xfbml: false, autoLogAppEvents: false });
      resolve(window.FB);
    };

    const script = document.createElement("script");
    script.src = "https://connect.facebook.net/en_US/sdk.js";
    script.async = true;
    script.defer = true;
    script.crossOrigin = "anonymous";
    script.onerror = () => {
      window.clearTimeout(timeout);
      reject(new Error("Could not load Meta's sign-in service."));
    };
    document.head.append(script);
  });
}

export default function App() {
  const [integration, setIntegration] = useState<IntegrationStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<WhatsAppAccount[]>([]);
  const [accountsError, setAccountsError] = useState<string | null>(null);
  const [user, setUser] = useState<AppUser | null>(null);
  const [userScannerStats, setUserScannerStats] = useState<UserScannerStats | null>(null);
  const [scannerNotice, setScannerNotice] = useState<string | null>(null);
  const [scannerStatsError, setScannerStatsError] = useState<string | null>(null);
  const [scannerStatsRefresh, setScannerStatsRefresh] = useState(0);
  const [csrfToken, setCsrfToken] = useState("");
  const [authLoading, setAuthLoading] = useState(true);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authReconnectUrl, setAuthReconnectUrl] = useState<string | null>(null);
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [signupBusy, setSignupBusy] = useState(false);
  const [signupError, setSignupError] = useState<string | null>(null);
  const [historyConsent, setHistoryConsent] = useState(false);
  const [personalConsent, setPersonalConsent] = useState(false);
  const [personalBusy, setPersonalBusy] = useState(false);
  const [personalAccountId, setPersonalAccountId] = useState<string | null>(null);
  const [personalState, setPersonalState] = useState<PersonalConnectionState | null>(null);
  const [personalDialogOpen, setPersonalDialogOpen] = useState(false);
  const [personalError, setPersonalError] = useState<string | null>(null);
  const [activeView, setActiveView] = useState<"inbox" | "contacts" | "settings">("inbox");
  const [contacts, setContacts] = useState<SyncedContact[]>([]);
  const [contactsQuery, setContactsQuery] = useState("");
  const [contactsNextCursor, setContactsNextCursor] = useState<string | null>(null);
  const [contactsLoading, setContactsLoading] = useState(false);
  const [contactsLoadingMore, setContactsLoadingMore] = useState(false);
  const [contactsError, setContactsError] = useState<string | null>(null);
  const [contactsConsentChecked, setContactsConsentChecked] = useState(false);
  const [contactsConsentBusyAccountId, setContactsConsentBusyAccountId] = useState<string | null>(null);
  const [contactsSyncBusyAccountId, setContactsSyncBusyAccountId] = useState<string | null>(null);
  const [contactsSyncNotice, setContactsSyncNotice] = useState<string | null>(null);
  const [contactsRefreshVersion, setContactsRefreshVersion] = useState(0);
  const [newMessageOpen, setNewMessageOpen] = useState(false);
  const [sendAccountId, setSendAccountId] = useState("");
  const [sendRecipientNumber, setSendRecipientNumber] = useState("");
  const [sendMessageBody, setSendMessageBody] = useState("");
  const [sendContactsQuery, setSendContactsQuery] = useState("");
  const [sendContacts, setSendContacts] = useState<SyncedContact[]>([]);
  const [sendContactsLoading, setSendContactsLoading] = useState(false);
  const [sendContactsError, setSendContactsError] = useState<string | null>(null);
  const [sendMessageBusy, setSendMessageBusy] = useState(false);
  const [sendMessageError, setSendMessageError] = useState<string | null>(null);
  const [sendMessageNotice, setSendMessageNotice] = useState<string | null>(null);
  const [sendRequest, setSendRequest] = useState<{ fingerprint: string; id: string } | null>(null);
  const [conversationSummaries, setConversationSummaries] = useState<ConversationSummary[]>([]);
  const [conversationsLoading, setConversationsLoading] = useState(false);
  const [conversationsError, setConversationsError] = useState<string | null>(null);
  const [conversationsRefresh, setConversationsRefresh] = useState(0);
  const [conversationFilter, setConversationFilter] = useState<"all" | "unread" | "groups" | "favorites">("all");
  const [conversationSearch, setConversationSearch] = useState("");
  const [debouncedConversationSearch, setDebouncedConversationSearch] = useState("");
  const conversationSearchRef = useRef<HTMLInputElement>(null);
  const [unreadConversations, setUnreadConversations] = useState<ConversationSummary[]>([]);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [notificationsLoading, setNotificationsLoading] = useState(false);
  const [notificationsError, setNotificationsError] = useState<string | null>(null);
  const [pinBusyConversationId, setPinBusyConversationId] = useState<string | null>(null);
  const [selectedConversation, setSelectedConversation] = useState<ActiveConversation | null>(null);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatMessagesLoading, setChatMessagesLoading] = useState(false);
  const [chatMessagesError, setChatMessagesError] = useState<string | null>(null);
  const [chatMessagesNextCursor, setChatMessagesNextCursor] = useState<string | null>(null);
  const [chatMessagesRefresh, setChatMessagesRefresh] = useState(0);
  const [messageReactionPickerId, setMessageReactionPickerId] = useState<string | null>(null);
  const [messageReactionBusyId, setMessageReactionBusyId] = useState<string | null>(null);
  const [messageReactionError, setMessageReactionError] = useState<{ messageId: string; text: string } | null>(null);
  const [olderGroupHistoryBusy, setOlderGroupHistoryBusy] = useState(false);
  const [olderGroupHistoryNotice, setOlderGroupHistoryNotice] = useState<string | null>(null);
  const [olderGroupHistoryError, setOlderGroupHistoryError] = useState<string | null>(null);
  const [chatDraft, setChatDraft] = useState("");
  const [quickReplyTemplates, setQuickReplyTemplates] = useState<QuickReplyTemplate[]>([]);
  const [quickReplyTemplatesLoading, setQuickReplyTemplatesLoading] = useState(false);
  const [quickReplyTemplatesError, setQuickReplyTemplatesError] = useState<string | null>(null);
  const [templatePickerOpen, setTemplatePickerOpen] = useState(false);
  const [chatAttachment, setChatAttachment] = useState<File | null>(null);
  const [voiceRecording, setVoiceRecording] = useState(false);
  const [voiceRecordingStarting, setVoiceRecordingStarting] = useState(false);
  const [voicePreparing, setVoicePreparing] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [attachmentMenuOpen, setAttachmentMenuOpen] = useState(false);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const documentInputRef = useRef<HTMLInputElement>(null);
  const voiceRecorderRef = useRef<MediaRecorder | null>(null);
  const recordingStreamRef = useRef<MediaStream | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const recordingSizeRef = useRef(0);
  const discardRecordingRef = useRef(false);
  const activeConversationIdRef = useRef(selectedConversation?.id ?? null);
  const componentMountedRef = useRef(true);
  activeConversationIdRef.current = selectedConversation?.id ?? null;
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  const [chatSending, setChatSending] = useState(false);
  const [chatSendError, setChatSendError] = useState<string | null>(null);
  const [chatSendRequest, setChatSendRequest] = useState<{ fingerprint: string; id: string } | null>(null);
  const [openingConversationContactId, setOpeningConversationContactId] = useState<string | null>(null);
  const [groupsSyncAccountId, setGroupsSyncAccountId] = useState<string | null>(null);
  const [groupsSyncNotice, setGroupsSyncNotice] = useState<string | null>(null);
  const [groupsSyncError, setGroupsSyncError] = useState<string | null>(null);
  const [historySyncBusyAccountId, setHistorySyncBusyAccountId] = useState<string | null>(null);
  const [historySyncNotice, setHistorySyncNotice] = useState<string | null>(null);
  const [historySyncError, setHistorySyncError] = useState<string | null>(null);

  useEffect(() => {
    if (!voiceRecording) return;
    const timer = window.setInterval(() => setRecordingSeconds((seconds) => seconds + 1), 1000);
    return () => window.clearInterval(timer);
  }, [voiceRecording]);

  useEffect(() => {
    const recorder = voiceRecorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      discardRecordingRef.current = true;
      recorder.stop();
    }
    setTemplatePickerOpen(false);
  }, [selectedConversation?.id]);

  useEffect(() => {
    componentMountedRef.current = true;
    return () => {
      componentMountedRef.current = false;
      const recorder = voiceRecorderRef.current;
      if (recorder && recorder.state !== "inactive") {
        discardRecordingRef.current = true;
        recorder.stop();
      }
      recordingStreamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    async function loadInitialState() {
      try {
        const [integrationResponse, sessionResponse] = await Promise.all([
          fetch("/api/integration/status", { signal: controller.signal }),
          fetch("/api/auth/me", { signal: controller.signal })
        ]);
        if (!integrationResponse.ok) throw new Error("Could not read integration status.");
        setIntegration((await integrationResponse.json()) as IntegrationStatus);

        if (sessionResponse.ok) {
          const session = (await sessionResponse.json()) as AuthResponse;
          if (!session.user || !session.csrfToken) throw new Error("The session response was incomplete.");
          window.history.replaceState(null, "", workspacePathForRole(session.user.role));
          setUser(session.user);
          setCsrfToken(session.csrfToken);
        } else if (sessionResponse.status === 401) {
          const csrfResponse = await fetch("/api/auth/csrf", { signal: controller.signal });
          if (!csrfResponse.ok) throw new Error("Could not start a sign-in session.");
          const csrf = (await csrfResponse.json()) as { csrfToken: string };
          setCsrfToken(csrf.csrfToken);
        } else {
          throw new Error("Could not verify the application session.");
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setLoadError("The Relay service is unavailable. Try again when the API is running.");
        setAuthError("The Relay service is unavailable. Try again shortly.");
      } finally {
        if (!controller.signal.aborted) setAuthLoading(false);
      }
    }

    void loadInitialState();
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (user?.role !== "USER") {
      setUserScannerStats(null);
      setScannerNotice(null);
      setScannerStatsError(null);
      return;
    }

    let cancelled = false;
    async function loadScannerStats() {
      try {
        const response = await fetch("/api/user/dashboard");
        const result = await response.json() as UserScannerStats & { error?: { message?: string } };
        if (!response.ok) throw new Error(result.error?.message ?? "Could not load scanner availability.");
        if (!cancelled) {
          setUserScannerStats(result);
          setScannerStatsError(null);
        }
      } catch (error) {
        if (!cancelled) setScannerStatsError(error instanceof Error ? error.message : "Could not load scanner availability.");
      }
    }

    void loadScannerStats();
    return () => { cancelled = true; };
  }, [scannerStatsRefresh, user?.id, user?.role]);

  useEffect(() => {
    if (user?.role !== "USER") return;
    const events = new EventSource("/api/user/scanner-events");
    events.addEventListener("scanner-allocation", (event) => {
      let allocation: ScannerAllocationEvent;
      try {
        allocation = JSON.parse((event as MessageEvent<string>).data) as ScannerAllocationEvent;
      } catch {
        setScannerStatsError("The scanner availability update could not be read.");
        return;
      }
      setScannerNotice(allocation.message);
      setUserScannerStats((current) => current
        ? {
            ...current,
            scannerLimit: allocation.scannerLimit,
            availableScanners: Math.max(0, allocation.scannerLimit - current.usedScanners)
          }
        : current);
      setScannerStatsRefresh((version) => version + 1);
    });
    return () => events.close();
  }, [user?.id, user?.role]);

  useEffect(() => {
    if (user?.role !== "USER") {
      setQuickReplyTemplates([]);
      setQuickReplyTemplatesError(null);
      setQuickReplyTemplatesLoading(false);
      return;
    }

    const controller = new AbortController();
    setQuickReplyTemplatesLoading(true);
    setQuickReplyTemplatesError(null);
    async function loadQuickReplies() {
      try {
        const templates = await fetchQuickReplyTemplates(controller.signal);
        if (!controller.signal.aborted) setQuickReplyTemplates(templates);
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        if (!controller.signal.aborted) {
          setQuickReplyTemplatesError(error instanceof Error ? error.message : "Could not load company quick replies.");
        }
      } finally {
        if (!controller.signal.aborted) setQuickReplyTemplatesLoading(false);
      }
    }

    void loadQuickReplies();
    return () => controller.abort();
  }, [user?.id, user?.role]);

  useEffect(() => {
    if (!user || !personalAccountId) return;
    const stream = new EventSource(`/api/whatsapp/personal/${encodeURIComponent(personalAccountId)}/events`);
    stream.onmessage = (event) => {
      try {
        const state = JSON.parse(event.data) as PersonalConnectionState;
        setPersonalState(state);
        setAccounts((current) => current.map((account) => {
          if (account.id !== personalAccountId) return account;
          const status = state.status === "connected"
            ? "CONNECTED"
            : state.status === "session_expired"
              ? "SESSION_EXPIRED"
              : state.status === "error"
                ? "ERROR"
                : "CONNECTING";
          return {
            ...account,
            status,
            phoneNumber: state.phoneNumber ?? account.phoneNumber,
            profileName: state.profileName ?? account.profileName
          };
        }));
        if (state.status === "connected") {
          setPersonalError(null);
          setAccountsError(null);
          setGroupsSyncError(null);
          setHistorySyncError(null);
          setConversationsRefresh((version) => version + 1);
          void fetch("/api/accounts")
            .then(async (response) => {
              const result = await readApiJson<{ accounts: WhatsAppAccount[]; error?: { message?: string } }>(response);
              if (!response.ok) throw new Error(result.error?.message ?? "Could not refresh connected accounts.");
              setAccounts(result.accounts);
              setAccountsError(null);
            })
            .catch((error: unknown) => {
              setAccountsError(error instanceof Error ? error.message : "Could not refresh connected accounts.");
            });
        }
      } catch {
        setPersonalError("Received an invalid QR connection update. Cancel this attempt and try again.");
      }
    };
    stream.onerror = () => {
      if (stream.readyState === EventSource.CLOSED) {
        const message = "Live QR updates ended before the attempt completed. Cancel it and start a new QR attempt.";
        setPersonalError(message);
        setPersonalState({ status: "error", message });
        setAccounts((current) => current.map((account) => (
          account.id === personalAccountId ? { ...account, status: "ERROR" } : account
        )));
      }
    };
    return () => stream.close();
  }, [personalAccountId, user]);

  useEffect(() => {
    if (!user) {
      setAccounts([]);
      setConversationSummaries([]);
      setUnreadConversations([]);
      return;
    }
    const controller = new AbortController();
    fetch("/api/accounts", { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Could not load connected accounts.");
        return (await response.json()) as { accounts: WhatsAppAccount[] };
      })
      .then((result) => {
        setAccounts(result.accounts);
        const hasConnectedPersonalAccount = result.accounts.some(
          (account) => account.accountType === "PERSONAL_WHATSAPP_UNOFFICIAL" && account.status === "CONNECTED"
        );
        const pendingPersonal = result.accounts.find(
          (account) => account.accountType === "PERSONAL_WHATSAPP_UNOFFICIAL" && account.status === "CONNECTING"
        );
        if (pendingPersonal) {
          setPersonalAccountId(pendingPersonal.id);
          setPersonalDialogOpen(true);
        }
        setAccountsError(null);
        if (hasConnectedPersonalAccount) {
          setGroupsSyncError((message) => message === "The personal WhatsApp account is not connected." ? null : message);
          setHistorySyncError((message) => message === "The personal WhatsApp account is not connected." ? null : message);
        }
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setAccountsError("Could not load connected accounts. Refresh to try again.");
      });
    return () => controller.abort();
  }, [user]);

  useEffect(() => {
    const timer = window.setTimeout(
      () => setDebouncedConversationSearch(conversationSearch.trim()),
      250
    );
    return () => window.clearTimeout(timer);
  }, [conversationSearch]);

  useEffect(() => {
    function handleSearchShortcut(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setActiveView("inbox");
        conversationSearchRef.current?.focus();
      }
      if (event.key === "Escape" && notificationsOpen) setNotificationsOpen(false);
    }
    window.addEventListener("keydown", handleSearchShortcut);
    return () => window.removeEventListener("keydown", handleSearchShortcut);
  }, [notificationsOpen]);

  useEffect(() => {
    if (!user) return;
    const controller = new AbortController();
    setConversationsLoading(true);
    setConversationsError(null);
    const params = new URLSearchParams({ filter: conversationFilter });
    if (debouncedConversationSearch) params.set("q", debouncedConversationSearch);
    fetch(`/api/accounts/conversations?${params}`, { signal: controller.signal })
      .then(async (response) => {
        const result = await readApiJson<ConversationListResponse>(response);
        if (!response.ok) throw new Error(result.error?.message ?? "Could not load conversations.");
        setConversationSummaries(result.conversations);
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setConversationsError(error instanceof Error ? error.message : "Could not load conversations.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setConversationsLoading(false);
      });
    return () => controller.abort();
  }, [user, conversationsRefresh, conversationFilter, debouncedConversationSearch]);

  useEffect(() => {
    if (!user) return;
    const controller = new AbortController();
    setNotificationsLoading(true);
    fetch("/api/accounts/conversations?filter=unread", { signal: controller.signal })
      .then(async (response) => {
        const result = await readApiJson<ConversationListResponse>(response);
        if (!response.ok) throw new Error(result.error?.message ?? "Could not load notifications.");
        setUnreadConversations(result.conversations);
        setNotificationsError(null);
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setNotificationsError(error instanceof Error ? error.message : "Could not load notifications.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setNotificationsLoading(false);
      });
    return () => controller.abort();
  }, [user, conversationsRefresh]);

  useEffect(() => {
    if (!user) return;
    const accountIds = accounts
      .filter((account) => account.status === "CONNECTED" && account.accountType === "PERSONAL_WHATSAPP_UNOFFICIAL")
      .map((account) => account.id);
    const streams = accountIds.map((accountId) => {
      const stream = new EventSource(`/api/accounts/${encodeURIComponent(accountId)}/messages/events`);
      stream.onmessage = (event) => {
        try {
          const update = JSON.parse(event.data) as { conversationId?: unknown };
          if (typeof update.conversationId !== "string") throw new Error("Missing conversation ID");
          setConversationsRefresh((version) => version + 1);
          if (update.conversationId === selectedConversation?.id) {
            setChatMessagesRefresh((version) => version + 1);
            setOlderGroupHistoryNotice(null);
            setHistorySyncNotice(null);
          }
        } catch {
          setConversationsError("Received an invalid live-message update. Refresh the inbox to continue.");
        }
      };
      return stream;
    });
    return () => streams.forEach((stream) => stream.close());
  }, [user, accounts, selectedConversation?.id]);

  useEffect(() => {
    if (!user || !selectedConversation) {
      setChatMessages([]);
      setChatMessagesNextCursor(null);
      return;
    }
    const controller = new AbortController();
    setChatMessagesLoading(true);
    setChatMessagesError(null);
    const params = new URLSearchParams({ limit: "50" });
    fetch(
      `/api/accounts/${encodeURIComponent(selectedConversation.accountId)}/conversations/${encodeURIComponent(selectedConversation.id)}/messages?${params}`,
      { signal: controller.signal }
    )
      .then(async (response) => {
        const result = await readApiJson<ConversationMessagesResponse>(response);
        if (!response.ok) throw new Error(result.error?.message ?? "Could not load this conversation.");
        setChatMessages(result.messages.slice().reverse());
        setChatMessagesNextCursor(result.nextCursor);
        setConversationsRefresh((version) => version + 1);
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setChatMessagesError(error instanceof Error ? error.message : "Could not load this conversation.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setChatMessagesLoading(false);
      });
    return () => controller.abort();
  }, [user, selectedConversation, chatMessagesRefresh]);

  useEffect(() => {
    if (!user || activeView !== "contacts") return;
    const controller = new AbortController();
    const params = new URLSearchParams({ limit: "50" });
    if (contactsQuery.trim()) params.set("q", contactsQuery.trim());

    setContactsLoading(true);
    setContactsError(null);
    setContacts([]);
    setContactsNextCursor(null);
    fetch(`/api/accounts/contacts?${params}`, { signal: controller.signal })
      .then(async (response) => {
        const result = await readApiJson<ContactsResponse>(response);
        if (!response.ok) throw new Error(result.error?.message ?? "Could not load contacts.");
        setContacts(result.contacts);
        setContactsNextCursor(result.nextCursor);
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setContactsError(error instanceof Error ? error.message : "Could not load contacts.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setContactsLoading(false);
      });

    return () => controller.abort();
  }, [user, activeView, contactsQuery, contactsRefreshVersion]);

  useEffect(() => {
    if (!newMessageOpen) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ limit: "20" });
    if (sendContactsQuery.trim()) params.set("q", sendContactsQuery.trim());

    setSendContactsLoading(true);
    setSendContactsError(null);
    setSendContacts([]);
    fetch(`/api/accounts/contacts?${params}`, { signal: controller.signal })
      .then(async (response) => {
        const result = await readApiJson<ContactsResponse>(response);
        if (!response.ok) throw new Error(result.error?.message ?? "Could not search synced contacts.");
        setSendContacts(result.contacts);
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setSendContactsError(error instanceof Error ? error.message : "Could not search synced contacts.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setSendContactsLoading(false);
      });

    return () => controller.abort();
  }, [newMessageOpen, sendContactsQuery]);

  useEffect(() => {
    const availableAccounts = accounts.filter(
      (account) => account.status === "CONNECTED" && account.accountType === "PERSONAL_WHATSAPP_UNOFFICIAL"
    );
    if (!availableAccounts.some((account) => account.id === sendAccountId)) {
      setSendAccountId(availableAccounts[0]?.id ?? "");
    }
    if (availableAccounts.length === 0) setNewMessageOpen(false);
  }, [accounts, sendAccountId]);

  async function handleAuthSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAuthBusy(true);
    setAuthError(null);
    setAuthReconnectUrl(null);
    try {
      const formData = new FormData(event.currentTarget);
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({
          email: formData.get("email"),
          password: formData.get("password")
        })
      });
      const result = (await response.json()) as AuthResponse;
      if (!response.ok) {
        if (result.error?.code === "ORIGIN_REJECTED" && result.error.reconnectUrl) {
          setAuthReconnectUrl(result.error.reconnectUrl);
        }
        throw new Error(result.error?.message ?? "Could not sign in.");
      }
      if (!result.user || !result.csrfToken) throw new Error("The session response was incomplete.");
      window.history.replaceState(null, "", workspacePathForRole(result.user.role));
      setUser(result.user);
      setCsrfToken(result.csrfToken);
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Could not sign in. Try again.");
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleLogout() {
    setAuthError(null);
    try {
      const response = await fetch("/api/auth/logout", {
        method: "POST",
        headers: { "x-csrf-token": csrfToken }
      });
      if (!response.ok) throw new Error("Could not sign out. Try again.");
      setUser(null);
      setPasswordVisible(false);
      window.history.replaceState(null, "", "/");
      setContacts([]);
      setActiveView("inbox");
      const csrfResponse = await fetch("/api/auth/csrf");
      if (!csrfResponse.ok) throw new Error("Signed out, but could not prepare the next sign-in.");
      const csrf = (await csrfResponse.json()) as { csrfToken: string };
      setCsrfToken(csrf.csrfToken);
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Could not sign out.");
    }
  }

  async function handleStartPersonalConnection() {
    if (!personalConsent) {
      setPersonalError("Confirm the account-linking risks and consent to storing available message history.");
      return;
    }
    if (userScannerStats?.availableScanners === 0) {
      setPersonalError(userScannerStats.scannerLimit === 0
        ? "No scanner slot is assigned to you yet. You are queued for the next available slot."
        : "All of your assigned scanner slots are in use. Disconnect an account or ask your Admin for help.");
      return;
    }
    setPersonalBusy(true);
    setPersonalError(null);
    setPersonalState({ status: "connecting" });
    try {
      const response = await fetch("/api/whatsapp/personal/attempt", {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({ consentGranted: true, messageHistoryConsentGranted: true })
      });
      const result = (await response.json()) as { accountId?: string; error?: { message?: string } };
      if (!response.ok || !result.accountId) {
        throw new Error(result.error?.message ?? "Could not start personal WhatsApp linking.");
      }
      setPersonalAccountId(result.accountId);
      setPersonalDialogOpen(true);
      setAccounts((current) => [{
        id: result.accountId!,
        accountType: "PERSONAL_WHATSAPP_UNOFFICIAL",
        status: "CONNECTING",
        phoneNumber: null,
        profileName: null,
        historyIsPartial: true,
        messageHistoryConsentAt: new Date().toISOString()
      }, ...current]);
    } catch (error) {
      setPersonalError(error instanceof Error ? error.message : "Could not start personal WhatsApp linking.");
    } finally {
      setPersonalBusy(false);
    }
  }

  async function handleCancelPersonalConnection() {
    if (!personalAccountId) return;
    setPersonalBusy(true);
    setPersonalError(null);
    try {
      const response = await fetch(`/api/whatsapp/personal/${encodeURIComponent(personalAccountId)}/attempt`, {
        method: "DELETE",
        headers: { "x-csrf-token": csrfToken }
      });
      const result = (await response.json()) as { error?: { message?: string } };
      if (!response.ok) throw new Error(result.error?.message ?? "Could not cancel the QR attempt.");
      setAccounts((current) => current.filter((account) => account.id !== personalAccountId));
      setPersonalAccountId(null);
      setPersonalState(null);
      setPersonalDialogOpen(false);
      setPersonalConsent(false);
    } catch (error) {
      setPersonalError(error instanceof Error ? error.message : "Could not cancel the QR attempt.");
    } finally {
      setPersonalBusy(false);
    }
  }

  async function handleLoadMoreContacts() {
    if (!contactsNextCursor || contactsLoadingMore) return;
    setContactsLoadingMore(true);
    setContactsError(null);
    const params = new URLSearchParams({ limit: "50", cursor: contactsNextCursor });
    if (contactsQuery.trim()) params.set("q", contactsQuery.trim());
    try {
      const response = await fetch(`/api/accounts/contacts?${params}`);
      const result = await readApiJson<ContactsResponse>(response);
      if (!response.ok) throw new Error(result.error?.message ?? "Could not load more contacts.");
      setContacts((current) => [...current, ...result.contacts]);
      setContactsNextCursor(result.nextCursor);
    } catch (error) {
      setContactsError(error instanceof Error ? error.message : "Could not load more contacts.");
    } finally {
      setContactsLoadingMore(false);
    }
  }

  async function handleOpenContactConversation(contact: SyncedContact) {
    const account = accounts.find(
      (item) => item.id === contact.whatsappAccount.id
        && item.accountType === "PERSONAL_WHATSAPP_UNOFFICIAL"
        && item.status === "CONNECTED"
    );
    if (!account || !contact.phoneNumber) {
      setContactsError("This contact does not have a usable number on a connected personal WhatsApp account.");
      return;
    }

    setOpeningConversationContactId(contact.id);
    setContactsError(null);
    try {
      const response = await fetch(`/api/accounts/${encodeURIComponent(account.id)}/conversations`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({ contactId: contact.id })
      });
      const result = await readApiJson<OpenConversationResponse>(response);
      if (!response.ok || !result.conversation || !result.contact) {
        throw new Error(result.error?.message ?? "Could not open this conversation.");
      }
      setSelectedConversation({
        id: result.conversation.id,
        accountId: account.id,
        type: "DIRECT",
        isPinned: result.conversation.isPinned,
        contactId: result.contact.id,
        displayName: result.contact.displayName,
        phoneNumber: result.contact.phoneNumber,
        profilePictureUrl: result.contact.profilePictureUrl
      });
      setChatSendError(null);
      setChatDraft("");
      setActiveView("inbox");
    } catch (error) {
      setContactsError(error instanceof Error ? error.message : "Could not open this conversation.");
    } finally {
      setOpeningConversationContactId(null);
    }
  }

  function handleOpenConversationSummary(conversation: ConversationSummary) {
    if (conversation.type === "DIRECT" && !conversation.contact?.phoneNumber) return;
    setSelectedConversation({
      id: conversation.id,
      accountId: conversation.whatsappAccountId,
      type: conversation.type,
      isPinned: conversation.isPinned,
      contactId: conversation.contact?.id ?? "",
      displayName: conversation.type === "GROUP"
        ? conversation.group?.name ?? "WhatsApp group"
        : conversation.contact?.displayName ?? null,
      phoneNumber: conversation.contact?.phoneNumber ?? "",
      profilePictureUrl: conversation.contact?.profilePictureUrl ?? null
    });
    setConversationSummaries((current) => current.map((item) => (
      item.id === conversation.id ? { ...item, unreadCount: 0 } : item
    )));
    setUnreadConversations((current) => current.filter((item) => item.id !== conversation.id));
    setChatSendError(null);
    setChatDraft("");
    setChatAttachment(null);
    setActiveView("inbox");
  }

  async function handleToggleConversationPin() {
    if (!selectedConversation || pinBusyConversationId === selectedConversation.id) return;
    const conversation = selectedConversation;
    setPinBusyConversationId(conversation.id);
    setConversationsError(null);
    try {
      const response = await fetch(
        `/api/accounts/${encodeURIComponent(conversation.accountId)}/conversations/${encodeURIComponent(conversation.id)}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
          body: JSON.stringify({ isPinned: !conversation.isPinned })
        }
      );
      const result = await readApiJson<{ conversation?: { isPinned: boolean }; error?: { message?: string } }>(response);
      if (!response.ok || !result.conversation) {
        throw new Error(result.error?.message ?? "Could not update this conversation's favourite status.");
      }
      const isPinned = result.conversation.isPinned;
      setSelectedConversation((current) => current?.id === conversation.id
        ? { ...current, isPinned }
        : current);
      setConversationSummaries((current) => current.map((item) => (
        item.id === conversation.id ? { ...item, isPinned } : item
      )));
      setConversationsRefresh((version) => version + 1);
    } catch (error) {
      setConversationsError(error instanceof Error ? error.message : "Could not update this conversation's favourite status.");
    } finally {
      setPinBusyConversationId(null);
    }
  }

  async function handleLoadOlderMessages() {
    if (!selectedConversation || !chatMessagesNextCursor || chatMessagesLoading) return;
    setChatMessagesLoading(true);
    setChatMessagesError(null);
    const params = new URLSearchParams({ limit: "50", cursor: chatMessagesNextCursor });
    try {
      const response = await fetch(
        `/api/accounts/${encodeURIComponent(selectedConversation.accountId)}/conversations/${encodeURIComponent(selectedConversation.id)}/messages?${params}`
      );
      const result = await readApiJson<ConversationMessagesResponse>(response);
      if (!response.ok) throw new Error(result.error?.message ?? "Could not load older messages.");
      const olderMessages = result.messages.slice().reverse();
      setChatMessages((current) => {
        const byId = new Map([...olderMessages, ...current].map((message) => [message.id, message]));
        return [...byId.values()].sort((left, right) => (
          new Date(left.sentAt).getTime() - new Date(right.sentAt).getTime()
        ));
      });
      setChatMessagesNextCursor(result.nextCursor);
    } catch (error) {
      setChatMessagesError(error instanceof Error ? error.message : "Could not load older messages.");
    } finally {
      setChatMessagesLoading(false);
    }
  }

  async function handleRequestOlderGroupHistory() {
    if (!selectedConversation || olderGroupHistoryBusy) return;
    setOlderGroupHistoryBusy(true);
    setOlderGroupHistoryNotice(null);
    setOlderGroupHistoryError(null);
    try {
      const response = await fetch(
        `/api/accounts/${encodeURIComponent(selectedConversation.accountId)}/conversations/${encodeURIComponent(selectedConversation.id)}/history`,
        { method: "POST", headers: { "x-csrf-token": csrfToken } }
      );
      const result = await readApiJson<{ status?: string; error?: { message?: string } }>(response);
      if (!response.ok || result.status !== "REQUESTED") {
        throw new Error(result.error?.message ?? "Could not request older messages.");
      }
      setOlderGroupHistoryNotice("Request sent. WhatsApp may provide older messages asynchronously, or return no additional history.");
    } catch (error) {
      setOlderGroupHistoryError(error instanceof Error ? error.message : "Could not request older messages.");
    } finally {
      setOlderGroupHistoryBusy(false);
    }
  }

  function handleChatAttachmentSelection(file: File | null) {
    setAttachmentMenuOpen(false);
    if (!file) return;
    if (!isSupportedChatAttachment(file)) {
      setChatSendError("Choose a supported image, MP4/3GPP video, audio or document no larger than 16 MB.");
      return;
    }
    setChatSendError(null);
    setChatAttachment(file);
  }

  function stopVoiceRecording(discard = false) {
    if (discard) discardRecordingRef.current = true;
    const recorder = voiceRecorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      recorder.stop();
    } else {
      recordingStreamRef.current?.getTracks().forEach((track) => track.stop());
      recordingStreamRef.current = null;
      setVoiceRecording(false);
      setVoiceRecordingStarting(false);
    }
  }

  async function handleVoiceRecordButton() {
    if (voiceRecording) {
      stopVoiceRecording();
      return;
    }
    if (voiceRecordingStarting || voicePreparing || chatAttachment) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setChatSendError("Voice recording is not supported in this browser.");
      return;
    }

    setChatSendError(null);
    setVoiceRecordingStarting(true);
    const conversationId = selectedConversation?.id ?? null;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!componentMountedRef.current || activeConversationIdRef.current !== conversationId) {
        stream.getTracks().forEach((track) => track.stop());
        if (componentMountedRef.current) setVoiceRecordingStarting(false);
        return;
      }
      recordingStreamRef.current = stream;
      recordedChunksRef.current = [];
      recordingSizeRef.current = 0;
      discardRecordingRef.current = false;
      const mimeType = ["audio/ogg;codecs=opus", "audio/webm;codecs=opus", "audio/mp4"]
        .find((candidate) => MediaRecorder.isTypeSupported(candidate));
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      voiceRecorderRef.current = recorder;
      recorder.ondataavailable = (event) => {
        if (event.data.size === 0) return;
        recordedChunksRef.current.push(event.data);
        recordingSizeRef.current += event.data.size;
        if (recordingSizeRef.current > MAX_CHAT_ATTACHMENT_BYTES) {
          discardRecordingRef.current = true;
          setChatSendError("Voice recordings must be no larger than 16 MB.");
          if (recorder.state !== "inactive") recorder.stop();
        }
      };
      recorder.onerror = () => {
        discardRecordingRef.current = true;
        setChatSendError("The voice recording failed. Please try again.");
        if (recorder.state !== "inactive") recorder.stop();
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((track) => track.stop());
        recordingStreamRef.current = null;
        voiceRecorderRef.current = null;
        setVoiceRecording(false);
        setVoiceRecordingStarting(false);
        setRecordingSeconds(0);
        const discarded = discardRecordingRef.current;
        discardRecordingRef.current = false;
        const chunks = recordedChunksRef.current;
        recordedChunksRef.current = [];
        recordingSizeRef.current = 0;
        if (discarded) return;
        const recordedType = (recorder.mimeType || chunks.find((chunk) => chunk.type)?.type || "audio/webm").toLowerCase();
        const recording = new Blob(chunks, { type: recordedType });
        if (recording.size === 0) {
          setChatSendError("No audio was recorded. Please try again.");
          return;
        }
        if (!componentMountedRef.current) return;
        setVoicePreparing(true);
        setChatSendError(null);
        try {
          const voiceNote = await prepareWhatsAppVoiceNote(recording, recordedType);
          if (!componentMountedRef.current || activeConversationIdRef.current !== conversationId) return;
          setChatAttachment(voiceNote);
        } catch (error) {
          if (componentMountedRef.current && activeConversationIdRef.current === conversationId) {
            setChatSendError(error instanceof Error ? error.message : "Could not prepare the voice note for WhatsApp.");
          }
        } finally {
          if (componentMountedRef.current) setVoicePreparing(false);
        }
      };
      recorder.start(1000);
      setRecordingSeconds(0);
      setVoiceRecording(true);
      setVoiceRecordingStarting(false);
    } catch (error) {
      recordingStreamRef.current?.getTracks().forEach((track) => track.stop());
      recordingStreamRef.current = null;
      voiceRecorderRef.current = null;
      setVoiceRecordingStarting(false);
      setChatSendError(error instanceof DOMException && error.name === "NotAllowedError"
        ? "Allow microphone access in your browser to record a voice message."
        : "Could not start voice recording. Check microphone access and try again.");
    }
  }

  async function handleSendChatMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedConversation || chatSending) return;
    const body = chatDraft.trim();
    const attachment = chatAttachment;
    if (attachment && !isSupportedChatAttachment(attachment)) {
      setChatSendError("Choose a supported image, MP4/3GPP video, audio or document no larger than 16 MB.");
      return;
    }
    if (attachment && body.length > 1024) {
      setChatSendError("Media attachment captions are limited to 1024 characters.");
      return;
    }

    if (selectedConversation.type === "GROUP") {
      if (!body && !attachment) return;

      const fingerprint = JSON.stringify([
        selectedConversation.accountId,
        selectedConversation.id,
        body,
        attachment ? [attachment.name, attachment.type, attachment.size, attachment.lastModified] : null
      ]);
      const requestId = chatSendRequest?.fingerprint === fingerprint ? chatSendRequest.id : crypto.randomUUID();
      setChatSendRequest({ fingerprint, id: requestId });
      setChatSending(true);
      setChatSendError(null);
      try {
        if (attachment) {
          await sendPersonalGroupMediaMessage(
            selectedConversation.accountId,
            selectedConversation.id,
            attachment,
            body,
            requestId,
            csrfToken
          );
        } else {
          await sendPersonalGroupTextMessage(
            selectedConversation.accountId,
            selectedConversation.id,
            body,
            requestId,
            csrfToken
          );
        }
        setChatDraft("");
        setChatAttachment(null);
        setAttachmentMenuOpen(false);
        setChatSendRequest(null);
        setEmojiPickerOpen(false);
        setChatMessagesRefresh((version) => version + 1);
        setConversationsRefresh((version) => version + 1);
      } catch (error) {
        setChatSendError(error instanceof Error ? error.message : "Could not confirm the group message send.");
      } finally {
        setChatSending(false);
      }
      return;
    }

    const recipientNumber = `+${selectedConversation.phoneNumber.replace(/\D/g, "")}`;
    if ((!body && !attachment) || !/^\+[1-9]\d{7,14}$/.test(recipientNumber)) return;

    const fingerprint = JSON.stringify([
      selectedConversation.accountId,
      recipientNumber,
      body,
      attachment ? [attachment.name, attachment.type, attachment.size, attachment.lastModified] : null
    ]);
    const requestId = chatSendRequest?.fingerprint === fingerprint ? chatSendRequest.id : crypto.randomUUID();
    setChatSendRequest({ fingerprint, id: requestId });
    setChatSending(true);
    setChatSendError(null);
    try {
      const result = attachment
        ? await sendPersonalMediaMessage(
            selectedConversation.accountId,
            recipientNumber,
            attachment,
            body,
            requestId,
            csrfToken
          )
        : await sendPersonalTextMessage(
            selectedConversation.accountId,
            recipientNumber,
            body,
            requestId,
            csrfToken
          );
      if (result.conversationId !== selectedConversation.id) {
        setSelectedConversation((current) => current && current.accountId === selectedConversation.accountId
          ? { ...current, id: result.conversationId }
          : current);
      }
      setChatDraft("");
      setChatAttachment(null);
      setAttachmentMenuOpen(false);
      setEmojiPickerOpen(false);
      setChatSendRequest(null);
      setChatMessagesRefresh((version) => version + 1);
      setConversationsRefresh((version) => version + 1);
    } catch (error) {
      setChatSendError(error instanceof Error ? error.message : "Could not confirm the message send.");
    } finally {
      setChatSending(false);
    }

  }

  async function handleSyncGroups(accountId: string) {
    setGroupsSyncAccountId(accountId);
    setGroupsSyncError(null);
    setGroupsSyncNotice(null);
    try {
      const response = await fetch(`/api/accounts/${encodeURIComponent(accountId)}/groups/sync`, {
        method: "POST",
        headers: { "x-csrf-token": csrfToken }
      });
      const result = await readApiJson<{ groupsAvailable?: number; isPartial?: boolean; error?: { message?: string } }>(response);
      if (!response.ok || typeof result.groupsAvailable !== "number") {
        throw new Error(result.error?.message ?? "Could not sync available groups.");
      }
      setGroupsSyncNotice(`WhatsApp provided ${result.groupsAvailable} groups. Group details and messages may be partial.`);
      setAccounts((current) => current.map((account) => account.id === accountId
        ? {
            ...account,
            synchronizationLogs: [
              { kind: "groups", state: "PARTIAL", isPartial: true },
              ...(account.synchronizationLogs ?? []).filter((log) => log.kind !== "groups")
            ]
          }
        : account));
      setConversationsRefresh((version) => version + 1);
    } catch (error) {
      setGroupsSyncError(error instanceof Error ? error.message : "Could not sync available groups.");
    } finally {
      setGroupsSyncAccountId(null);
    }
  }

  async function handleRequestGroupHistory(accountId: string) {
    const confirmed = window.confirm(
      "Request the chat history WhatsApp makes available? Relay will store available direct and group message text and attachment metadata. Media files are fetched from WhatsApp only when opened and are not retained. This private history may be incomplete, and requesting it reconnects the linked device."
    );
    if (!confirmed) return;
    setHistorySyncBusyAccountId(accountId);
    setHistorySyncError(null);
    setHistorySyncNotice(null);
    try {
      const response = await fetch(`/api/accounts/${encodeURIComponent(accountId)}/history/sync`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({ consentGranted: true })
      });
      const result = await readApiJson<{ status?: string; isPartial?: boolean; error?: { message?: string } }>(response);
      if (!response.ok || result.status !== "REQUESTED") {
        throw new Error(result.error?.message ?? "Could not request available message history.");
      }
      setAccounts((current) => current.map((account) => (
        account.id === accountId
          ? { ...account, messageHistoryConsentAt: new Date().toISOString() }
          : account
      )));
      setHistorySyncNotice(
        "History request started. Relay will show only messages WhatsApp provides; the available history may be incomplete."
      );
    } catch (error) {
      setHistorySyncError(error instanceof Error ? error.message : "Could not request available message history.");
    } finally {
      setHistorySyncBusyAccountId(null);
    }
  }

  async function handleRequestMessageMedia(accountId: string, messageId: string): Promise<void> {
    const response = await fetch(
      `/api/accounts/${encodeURIComponent(accountId)}/messages/${encodeURIComponent(messageId)}/media/request`,
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({})
      }
    );
    const result = await readApiJson<{ status?: "REQUESTED" | "AVAILABLE"; error?: { message?: string } }>(response);
    if (!response.ok || (result.status !== "REQUESTED" && result.status !== "AVAILABLE")) {
      throw new Error(result.error?.message ?? "Could not request this media.");
    }
    setChatMessagesRefresh((version) => version + 1);
    if (result.status === "REQUESTED") {
      window.setTimeout(() => setChatMessagesRefresh((version) => version + 1), 3000);
    }
  }

  async function handleMessageReaction(messageId: string, emoji: string): Promise<void> {
    if (!selectedConversation || messageReactionBusyId) return;
    setMessageReactionBusyId(messageId);
    setMessageReactionError(null);
    try {
      const response = await fetch(
        `/api/accounts/${encodeURIComponent(selectedConversation.accountId)}/messages/${encodeURIComponent(messageId)}/reactions`,
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
          body: JSON.stringify({ emoji })
        }
      );
      const result = await readApiJson<{
        reactions?: ChatMessage["reactions"];
        error?: { message?: string };
      }>(response);
      if (!response.ok || !result.reactions) {
        throw new Error(result.error?.message ?? "Could not react to this message.");
      }
      const reactions = result.reactions;
      setChatMessages((current) => current.map((message) => (
        message.id === messageId ? { ...message, reactions } : message
      )));
      setMessageReactionPickerId(null);
    } catch (error) {
      setMessageReactionError({
        messageId,
        text: error instanceof Error ? error.message : "Could not react to this message."
      });
    } finally {
      setMessageReactionBusyId(null);
    }
  }

  async function handleGrantContactsConsent(accountId: string) {
    if (!contactsConsentChecked) {
      setContactsError("Confirm that you consent to storing the available contacts for this account.");
      return;
    }
    setContactsConsentBusyAccountId(accountId);
    setContactsError(null);
    try {
      const response = await fetch(`/api/accounts/${encodeURIComponent(accountId)}/contacts/consent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({ consentGranted: true })
      });
      const result = await readApiJson<{ contactsConsentGrantedAt?: string; error?: { message?: string } }>(response);
      if (!response.ok || !result.contactsConsentGrantedAt) {
        throw new Error(result.error?.message ?? "Could not enable contact sync.");
      }
      setAccounts((current) => current.map((account) => (
        account.id === accountId ? { ...account, contactsConsentGrantedAt: result.contactsConsentGrantedAt } : account
      )));
      setContactsConsentChecked(false);
      setContactsConsentBusyAccountId(null);
      await handleSyncContacts(accountId);
    } catch (error) {
      setContactsError(error instanceof Error ? error.message : "Could not enable contact sync.");
    } finally {
      setContactsConsentBusyAccountId(null);
    }
  }

  async function handleSyncContacts(accountId: string) {
    setContactsSyncBusyAccountId(accountId);
    setContactsError(null);
    setContactsSyncNotice(null);
    try {
      const response = await fetch(`/api/accounts/${encodeURIComponent(accountId)}/contacts/sync`, {
        method: "POST",
        headers: { "x-csrf-token": csrfToken }
      });
      const result = await readApiJson<{ contactsAvailable?: number; error?: { message?: string } }>(response);
      if (!response.ok || typeof result.contactsAvailable !== "number") {
        throw new Error(result.error?.message ?? "Could not sync available contacts.");
      }
      setContactsSyncNotice(result.contactsAvailable > 0
        ? `WhatsApp has provided ${result.contactsAvailable} contact records for this account. The list may be partial.`
        : "WhatsApp did not provide contacts for this sync. The account may have no available contact data, or the provider may not expose it.");
      setContactsRefreshVersion((version) => version + 1);
    } catch (error) {
      setContactsError(error instanceof Error ? error.message : "Could not sync available contacts.");
    } finally {
      setContactsSyncBusyAccountId(null);
    }
  }

  async function handleRevokeContactsConsent(accountId: string) {
    if (!window.confirm("Stop contact sync and delete the contacts stored for this account in Relay?")) return;
    setContactsConsentBusyAccountId(accountId);
    setContactsError(null);
    try {
      const response = await fetch(`/api/accounts/${encodeURIComponent(accountId)}/contacts/consent`, {
        method: "DELETE",
        headers: { "x-csrf-token": csrfToken }
      });
      const result = await readApiJson<{ error?: { message?: string } }>(response);
      if (!response.ok) throw new Error(result.error?.message ?? "Could not stop contact sync.");
      setAccounts((current) => current.map((account) => (
        account.id === accountId ? { ...account, contactsConsentGrantedAt: null } : account
      )));
      setContactsRefreshVersion((version) => version + 1);
    } catch (error) {
      setContactsError(error instanceof Error ? error.message : "Could not stop contact sync.");
    } finally {
      setContactsConsentBusyAccountId(null);
    }
  }

  async function handleSendTextMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sendMessageBusy || !sendAccountId) return;
    const recipientNumber = sendRecipientNumber.trim();
    const body = sendMessageBody.trim();
    const fingerprint = JSON.stringify([sendAccountId, recipientNumber, body]);
    const requestId = sendRequest?.fingerprint === fingerprint ? sendRequest.id : crypto.randomUUID();
    setSendRequest({ fingerprint, id: requestId });
    setSendMessageBusy(true);
    setSendMessageError(null);
    setSendMessageNotice(null);
    try {
      const result = await sendPersonalTextMessage(sendAccountId, recipientNumber, body, requestId, csrfToken);
      setSendMessageBody("");
      setSendRecipientNumber("");
      setSendRequest(null);
      setSelectedConversation({
        id: result.conversationId,
        accountId: sendAccountId,
        type: "DIRECT",
        isPinned: false,
        contactId: "",
        displayName: null,
        phoneNumber: recipientNumber.replace(/\D/g, ""),
        profilePictureUrl: null
      });
      setNewMessageOpen(false);
      setActiveView("inbox");
      setChatMessagesRefresh((version) => version + 1);
      setConversationsRefresh((version) => version + 1);
    } catch (error) {
      setSendMessageError(error instanceof Error ? error.message : "Could not confirm the message send.");
    } finally {
      setSendMessageBusy(false);
    }
  }

  async function handleConnectAccount() {
    if (!historyConsent) {
      setSignupError("Confirm consent to continue with Meta's official Business App onboarding.");
      return;
    }
    if (userScannerStats?.availableScanners === 0) {
      setSignupError(userScannerStats.scannerLimit === 0
        ? "No scanner slot is assigned to you yet. You are queued for the next available slot."
        : "All of your assigned scanner slots are in use. Disconnect an account or ask your Admin for help.");
      return;
    }
    setSignupBusy(true);
    setSignupError(null);
    try {
      const configResponse = await fetch("/api/whatsapp/embedded-signup/config");
      const publicConfig = (await configResponse.json()) as {
        appId?: string;
        configId?: string;
        graphApiVersion?: string;
        error?: { message?: string };
      };
      if (!configResponse.ok || !publicConfig.appId || !publicConfig.configId || !publicConfig.graphApiVersion) {
        throw new Error(publicConfig.error?.message ?? "Official onboarding is not configured.");
      }

      const attemptResponse = await fetch("/api/whatsapp/embedded-signup/attempt", {
        method: "POST",
        headers: { "x-csrf-token": csrfToken }
      });
      const attempt = (await attemptResponse.json()) as { attemptToken?: string; error?: { message?: string } };
      if (!attemptResponse.ok || !attempt.attemptToken) {
        throw new Error(attempt.error?.message ?? "Could not start a secure connection attempt.");
      }

      const facebook = await loadFacebookSdk(publicConfig.appId, publicConfig.graphApiVersion);
      let cleanupSessionListener = () => {};
      const sessionPromise = new Promise<{ event: string; phoneNumberId: string; messagingAccountId: string }>((resolve, reject) => {
        const timeout = window.setTimeout(
          () => reject(new Error("Meta onboarding timed out. Start a new attempt.")),
          120_000
        );
        const handleMessage = (message: MessageEvent) => {
          try {
            const origin = new URL(message.origin);
            if (origin.protocol !== "https:" || !(origin.hostname === "facebook.com" || origin.hostname.endsWith(".facebook.com"))) return;
            const payload = (typeof message.data === "string" ? JSON.parse(message.data) : message.data) as {
              type?: unknown;
              event?: unknown;
              data?: { phone_number_id?: unknown; waba_id?: unknown };
            };
            if (payload?.type !== "WA_EMBEDDED_SIGNUP") return;
            if (payload.event === "CANCEL" || payload.event === "ERROR") {
              reject(new Error("Meta onboarding was cancelled or reported an error."));
              return;
            }
            if (typeof payload.event !== "string" || !payload.data) return;
            if (typeof payload.data.phone_number_id !== "string" || typeof payload.data.waba_id !== "string") return;
            resolve({
              event: payload.event,
              phoneNumberId: payload.data.phone_number_id,
              messagingAccountId: payload.data.waba_id
            });
          } catch {
            // Ignore unrelated or malformed cross-window messages.
          }
        };
        window.addEventListener("message", handleMessage);
        cleanupSessionListener = () => {
          window.removeEventListener("message", handleMessage);
          window.clearTimeout(timeout);
        };
      });

      const loginPromise = new Promise<string>((resolve, reject) => {
        facebook.login(
          (result) => {
            if (result.authResponse?.code) resolve(result.authResponse.code);
            else reject(new Error("Meta did not return an authorization code. Start a new attempt."));
          },
          {
            config_id: publicConfig.configId!,
            response_type: "code",
            override_default_response_type: true,
            extras: {
              setup: {},
              sessionInfoVersion: "3"
            }
          }
        );
      });

      let completed: { event: string; phoneNumberId: string; messagingAccountId: string };
      let authorizationCode: string;
      try {
        [authorizationCode, completed] = await Promise.all([loginPromise, sessionPromise]);
      } finally {
        cleanupSessionListener();
      }

      const completeResponse = await fetch("/api/whatsapp/embedded-signup/complete", {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({
          attemptToken: attempt.attemptToken,
          code: authorizationCode,
          messagingAccountId: completed.messagingAccountId,
          phoneNumberId: completed.phoneNumberId,
          event: completed.event,
          consentGranted: historyConsent
        })
      });
      const completion = (await completeResponse.json()) as {
        account?: WhatsAppAccount;
        synchronization?: Array<{ kind: string; status: string }>;
        error?: { message?: string };
      };
      if (!completeResponse.ok || !completion.account) {
        throw new Error(completion.error?.message ?? "Meta could not complete account onboarding.");
      }
      const connectedAccount = {
        ...completion.account,
        synchronizationLogs: completion.synchronization?.map((item) => ({
          kind: item.kind,
          state: item.status,
          isPartial: true
        }))
      };
      setAccounts((current) => [connectedAccount, ...current.filter((account) => account.id !== connectedAccount.id)]);
      setHistoryConsent(false);
    } catch (error) {
      setSignupError(error instanceof Error ? error.message : "Could not connect the account.");
    } finally {
      setSignupBusy(false);
    }
  }

  async function handleDisconnectAccount(accountId: string) {
    setAccountsError(null);
    try {
      const response = await fetch(`/api/accounts/${encodeURIComponent(accountId)}`, {
        method: "DELETE",
        headers: { "x-csrf-token": csrfToken }
      });
      const result = (await response.json()) as { notice?: string; error?: { message?: string } };
      if (!response.ok) throw new Error(result.error?.message ?? "Could not disconnect the account.");
      setAccounts((current) => current.filter((account) => account.id !== accountId));
      setScannerStatsRefresh((version) => version + 1);
      if (personalAccountId === accountId) {
        setPersonalAccountId(null);
        setPersonalState(null);
        setPersonalDialogOpen(false);
      }
      setAccountsError(result.notice ?? "Stored credentials were removed.");
    } catch (error) {
      setAccountsError(error instanceof Error ? error.message : "Could not disconnect the account.");
    }
  }

  if (authLoading) {
    return <main className="loading-screen"><div className="brand-mark"><span>r</span></div><p>Opening your workspace…</p></main>;
  }
  if (!user) {
    return (
      <main className="auth-shell auth-login-shell">
        <section className="auth-showcase" aria-label="Relay WhatsApp management">
          <div className="auth-showcase-brand">
            <span className="auth-showcase-logo"><MessageCircle size={31} fill="currentColor" /></span>
            <span className="auth-showcase-divider" />
            <div><strong>WhatsApp<br />Multi-Account Manager</strong><span>Connect · Manage · Communicate</span></div>
          </div>
          <div className="auth-showcase-copy">
            <p className="auth-showcase-kicker">RELAY BUSINESS MESSAGING</p>
            <h2>Smarter WhatsApp<br />Management for Your Business</h2>
            <p>Connect multiple WhatsApp accounts, manage users, and stay in control — all in one powerful platform.</p>
          </div>
          <div className="auth-feature-grid">
            <article><span><QrCode size={20} /></span><strong>Scan &amp; Connect</strong><small>WhatsApp accounts</small></article>
            <article><span><UsersRound size={20} /></span><strong>Manage Users</strong><small>&amp; Accounts</small></article>
            <article><span><ShieldCheck size={20} /></span><strong>Track &amp; Monitor</strong><small>Activity securely</small></article>
          </div>
          <div className="auth-phone-stage" aria-hidden="true">
            <span className="auth-stage-orbit orbit-a" />
            <span className="auth-stage-orbit orbit-b" />
            <span className="auth-floating-bubble bubble-left"><MessageCircle size={19} /></span>
            <span className="auth-floating-bubble bubble-right"><Send size={18} /></span>
            <div className="auth-phone">
              <div className="auth-phone-screen">
                <span className="auth-phone-notch" />
                <div className="auth-phone-status"><span>9:41</span><span>● ● ●</span></div>
                <div className="auth-phone-header"><span className="auth-phone-avatar"><MessageCircle size={14} /></span><span><strong>Relay Inbox</strong><small>Accounts connected</small></span><i /></div>
                <div className="auth-phone-messages">
                  <span className="auth-phone-message inbound">Welcome to your workspace.</span>
                  <span className="auth-phone-message outbound">All your conversations, together.</span>
                  <span className="auth-phone-message inbound">That makes it easy!</span>
                </div>
                <div className="auth-phone-composer"><span>Message</span><Send size={13} /></div>
              </div>
            </div>
            <span className="auth-stage-spark spark-one" />
            <span className="auth-stage-spark spark-two" />
          </div>
          <div className="auth-showcase-footer"><span /><strong>One workspace. Every conversation.</strong><span /></div>
        </section>
        <section className="auth-login-panel">
          <div className="auth-card auth-login-card">
            <div className="auth-welcome-mark" aria-hidden="true"><span>R</span><i /></div>
            <h1>Welcome Back!</h1>
            <p className="auth-intro">Sign in to your WhatsApp Management Portal</p>
            <form className="auth-form auth-login-form" onSubmit={handleAuthSubmit}>
              <label className="auth-visually-hidden" htmlFor="email">Email address</label>
              <div className="auth-input-wrap">
                <Mail size={18} aria-hidden="true" />
                <input id="email" name="email" type="email" autoComplete="email" required maxLength={254} placeholder="Email Address" />
              </div>
              <label className="auth-visually-hidden" htmlFor="password">Password</label>
              <div className="auth-input-wrap">
                <LockKeyhole size={18} aria-hidden="true" />
                <input id="password" name="password" type={passwordVisible ? "text" : "password"} autoComplete="current-password" required minLength={12} maxLength={128} placeholder="Password" />
                <button className="auth-password-toggle" type="button" aria-label={passwordVisible ? "Hide password" : "Show password"} aria-pressed={passwordVisible} onClick={() => setPasswordVisible((visible) => !visible)}>
                  {passwordVisible ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
              {authError && <p className="form-error" role="alert">{authError}</p>}
              {authReconnectUrl && (
                <a className="auth-reconnect" href={authReconnectUrl}>
                  <RefreshCw size={15} aria-hidden="true" />
                  Reconnect to the sign-in page
                </a>
              )}
              <button className="primary-button auth-submit" type="submit" disabled={authBusy || !csrfToken}>
                {authBusy ? "Please wait…" : <><ArrowUpRight size={17} />Sign In</>}
              </button>
            </form>
            <div className="auth-role-note"><ShieldCheck size={16} /><span>Your role is detected automatically from your email.</span></div>
            <div className="auth-secure-note"><span><ShieldCheck size={19} /></span><div><strong>Secure &amp; Encrypted Login</strong><small>Your data is always protected</small></div></div>
          </div>
          <p className="auth-panel-footer">© Relay Business Messaging · Protected workspace access</p>
        </section>
      </main>
    );
  }
  if (user.role === "ADMIN") {
    return <AdminDashboard user={user} csrfToken={csrfToken} onLogout={() => { void handleLogout(); }} />;
  }
  if (user.role === "SUPER_ADMIN") {
    return <RoleDashboard user={user} csrfToken={csrfToken} onLogout={() => { void handleLogout(); }} />;
  }

  const configured = integration?.configuration === "configured";
  const setupStatusLabel = loadError
    ? loadError
    : !integration
      ? "Checking integration status…"
      : configured
        ? "Meta credentials configured · account approval is handled by Meta"
        : "Meta integration not configured";
  const personalQrEnabled = integration?.personalQrEnabled === true;
  const hasConnectedAccount = accounts.some((account) => account.status === "CONNECTED");
  const hasPersonalAccount = accounts.some(
    (account) => account.status === "CONNECTED" && account.accountType === "PERSONAL_WHATSAPP_UNOFFICIAL"
  );
  const personalAccountsNeedingContactConsent = accounts.filter(
    (account) => account.status === "CONNECTED"
      && account.accountType === "PERSONAL_WHATSAPP_UNOFFICIAL"
      && !account.contactsConsentGrantedAt
  );
  const personalAccountsWithContactConsent = accounts.filter(
    (account) => account.status === "CONNECTED"
      && account.accountType === "PERSONAL_WHATSAPP_UNOFFICIAL"
      && Boolean(account.contactsConsentGrantedAt)
  );
  const connectedPersonalAccounts = accounts.filter(
    (account) => account.status === "CONNECTED" && account.accountType === "PERSONAL_WHATSAPP_UNOFFICIAL"
  );
  const settingsAccountErrors = [...new Set([accountsError, groupsSyncError, historySyncError].filter((message): message is string => message !== null))]
    .filter((message) => connectedPersonalAccounts.length === 0 || (
      message !== "The personal WhatsApp account is not connected."
      && !message.includes("credentials were removed")
    ));
  const selectedWhatsAppAccount = selectedConversation
    ? accounts.find((account) => account.id === selectedConversation.accountId)
    : undefined;
  const sendAccountContacts = sendContacts.filter((contact) => contact.whatsappAccount.id === sendAccountId);
  const unreadConversationCount = unreadConversations.reduce((total, conversation) => total + conversation.unreadCount, 0);

  return (
    <main className="app-shell">
      <aside className="rail">
        <div className="brand-mark" aria-label="Relay">
          <span>r</span>
        </div>
        <div className="rail-divider" />
        <button className={`rail-button ${activeView === "inbox" ? "selected" : ""}`} aria-label="Inbox" onClick={() => setActiveView("inbox")}>
          <MessageCircle size={19} />
        </button>
        <button className={`rail-button ${activeView === "contacts" ? "selected" : ""}`} aria-label="Contacts" onClick={() => setActiveView("contacts")}>
          <ContactRound size={19} />
        </button>
        <button
          className={`rail-button ${activeView === "inbox" && conversationFilter === "groups" ? "selected" : ""}`}
          aria-label="Groups"
          title="Show synced groups"
          onClick={() => {
            setActiveView("inbox");
            setConversationFilter("groups");
          }}
        >
          <UsersRound size={19} />
        </button>
        <button className="rail-button" aria-label="Archived" disabled title="Archived-chat browsing is not implemented yet">
          <Archive size={19} />
        </button>
        <div className="rail-spacer" />
        <button className="rail-button" aria-label="Help">
          <CircleHelp size={19} />
        </button>
        <button
          className={`rail-button ${activeView === "settings" ? "selected" : ""}`}
          aria-label="Settings"
          title="Account settings"
          onClick={() => setActiveView("settings")}
        >
          <Settings size={19} />
        </button>
        <div className="user-avatar" title={user.email}>{user.email.slice(0, 1).toUpperCase()}</div>
      </aside>

      <section className="workspace">
        <header className="topbar">
          <div className="topbar-brand">
            <button className="icon-button mobile-menu" aria-label="Open navigation">
              <PanelLeftClose size={18} />
            </button>
            <div>
              <p className="eyebrow">WORKSPACE</p>
              <button className="workspace-switcher">
                My workspace <ChevronDown size={14} />
              </button>
            </div>
          </div>
          <div className="topbar-actions">
            <button
              className="mobile-view-toggle"
              onClick={() => setActiveView((view) => view === "inbox" ? "contacts" : "inbox")}
            >
              {activeView === "inbox" ? "Contacts" : "Inbox"}
            </button>
            <span className="secure-label"><ShieldCheck size={15} /> Private workspace</span>
            <div className="notification-wrap">
              <button
                className="icon-button notification-button"
                aria-label={`Notifications${unreadConversationCount ? `, ${unreadConversationCount} unread` : ""}`}
                aria-expanded={notificationsOpen}
                onClick={() => setNotificationsOpen((open) => !open)}
              >
                <Bell size={18} />
                {unreadConversationCount > 0 && (
                  <span className="notification-badge">{unreadConversationCount > 99 ? "99+" : unreadConversationCount}</span>
                )}
              </button>
              {notificationsOpen && (
                <section className="notification-popover" aria-label="Inbox notifications">
                  <header>
                    <div>
                      <strong>Unread conversations</strong>
                      <span>New messages seen by Relay</span>
                    </div>
                    <button className="icon-button" aria-label="Close notifications" onClick={() => setNotificationsOpen(false)}>
                      <X size={16} />
                    </button>
                  </header>
                  {notificationsLoading ? (
                    <p className="notification-empty">Loading notifications…</p>
                  ) : notificationsError ? (
                    <p className="notification-error" role="alert">{notificationsError}</p>
                  ) : unreadConversations.length > 0 ? (
                    <div className="notification-list">
                      {unreadConversations.map((conversation) => (
                        <button
                          key={conversation.id}
                          className="notification-item"
                          onClick={() => {
                            setNotificationsOpen(false);
                            setConversationFilter("all");
                            handleOpenConversationSummary(conversation);
                          }}
                        >
                          <span className={`contact-avatar ${conversation.type === "GROUP" ? "group-avatar" : ""}`}>
                            {conversation.type === "GROUP"
                              ? <UsersRound size={15} />
                              : getConversationTitle(conversation).slice(0, 1).toUpperCase()}
                          </span>
                          <span className="notification-item-copy">
                            <strong>{getConversationTitle(conversation)}</strong>
                            <span>{getConversationPreview(conversation)}</span>
                          </span>
                          <span className="unread-badge">{conversation.unreadCount}</span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="notification-empty">No locally tracked unread conversations. WhatsApp’s complete unread state is not imported.</p>
                  )}
                </section>
              )}
            </div>
            <button className="logout-button" onClick={() => void handleLogout()}><LogOut size={15} /> Sign out</button>
          </div>
        </header>

        <div className={`content ${activeView === "contacts" ? "contacts-open" : ""} ${activeView === "settings" ? "settings-open" : ""} ${selectedConversation && activeView === "inbox" ? "chat-open" : ""}`}>
          {authError && <p className="workspace-alert" role="alert">{authError}</p>}
          <aside className="inbox-panel">
            <div className="inbox-heading">
              <div>
                <p className="eyebrow">MESSAGING</p>
                <h1>Inbox</h1>
              </div>
              <button
                className="icon-button"
                aria-label="Compose a text message"
                title="Compose a text message"
                disabled={connectedPersonalAccounts.length === 0}
                onClick={() => {
                  setSendMessageError(null);
                  setSendMessageNotice(null);
                  setNewMessageOpen(true);
                }}
              >
                <Plus size={19} />
              </button>
            </div>
            {user?.role === "USER" && (
              <section className="scanner-capacity-summary" aria-label="Scanner availability">
                <div>
                  <strong>Scanner slots</strong>
                  <span>{userScannerStats
                    ? `${userScannerStats.usedScanners} in use · ${userScannerStats.availableScanners} available`
                    : "Loading availability…"}</span>
                </div>
                <p>{scannerStatsError
                  ? scannerStatsError
                  : userScannerStats?.scannerLimit === 0
                    ? "You are in the scanner queue. Your Admin can see your pending allocation on the team dashboard."
                    : userScannerStats?.availableScanners === 0
                      ? "All assigned scanner slots are currently in use."
                      : "Your WhatsApp connections use the scanner slots assigned to your account."}</p>
                {scannerNotice && <p className="scanner-allocation-notice" role="status">{scannerNotice}</p>}
              </section>
            )}

            <div className="search-field">
              <Search size={16} />
              <input
                ref={conversationSearchRef}
                type="search"
                value={conversationSearch}
                placeholder="Search conversations"
                aria-label="Search conversations"
                onChange={(event) => setConversationSearch(event.target.value)}
              />
              {conversationSearch
                ? <button type="button" className="search-clear" aria-label="Clear search" onClick={() => setConversationSearch("")}><X size={14} /></button>
                : <kbd>⌘ K</kbd>}
            </div>

            <div className="filter-row">
              <button className={`filter-chip ${conversationFilter === "all" ? "active" : ""}`} onClick={() => setConversationFilter("all")}>All</button>
              <button className={`filter-chip ${conversationFilter === "unread" ? "active" : ""}`} onClick={() => setConversationFilter("unread")}>Unread</button>
              <button className={`filter-chip ${conversationFilter === "favorites" ? "active" : ""}`} onClick={() => setConversationFilter("favorites")}>Favourites</button>
              <button className={`filter-chip ${conversationFilter === "groups" ? "active" : ""}`} onClick={() => setConversationFilter("groups")}>Groups</button>
            </div>

            {conversationsLoading && conversationSummaries.length === 0 ? (
              <p className="conversation-list-empty">Loading chats…</p>
            ) : conversationSummaries.length > 0 ? (
              <div className="conversation-list" aria-label="Chats">
                {conversationSummaries.map((conversation) => {
                  const title = getConversationTitle(conversation);
                  return (
                    <button
                      type="button"
                      className={`conversation-row ${selectedConversation?.id === conversation.id ? "selected" : ""}`}
                      key={conversation.id}
                      onClick={() => handleOpenConversationSummary(conversation)}
                      disabled={conversation.type === "DIRECT" && !conversation.contact?.phoneNumber}
                    >
                      <span className={`contact-avatar ${conversation.type === "GROUP" ? "group-avatar" : ""}`}>
                        {conversation.type === "GROUP" ? <UsersRound size={16} /> : title.slice(0, 1).toUpperCase()}
                      </span>
                      <span className="conversation-row-main">
                        <span className="conversation-row-title">{title}{conversation.isPinned && <Star className="pinned-star" size={12} fill="currentColor" />}</span>
                        <span className="conversation-row-preview">{getConversationPreview(conversation)}</span>
                      </span>
                      <span className="conversation-row-meta">
                        <time>{conversation.lastMessageAt ? formatMessageTime(conversation.lastMessageAt) : ""}</time>
                        {conversation.unreadCount > 0 && <span className="unread-badge">{conversation.unreadCount}</span>}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : conversationFilter !== "all" || debouncedConversationSearch ? (
              <p className="conversation-list-empty">
                {conversationFilter === "unread"
                  ? "No unread conversations."
                  : conversationFilter === "favorites"
                    ? "No favourite conversations yet. Open a chat and use the star to add one."
                    : conversationFilter === "groups"
                      ? "No groups found. Sync groups from a connected account."
                      : "No conversations match your search."}
              </p>
            ) : (
              <div className="inbox-empty">
                <div className="empty-icon"><MessageCircle size={22} /></div>
                <h2>{hasConnectedAccount ? "No chats opened yet" : "No accounts connected"}</h2>
                <p>{hasConnectedAccount
                  ? hasPersonalAccount
                    ? "Select a synced contact or group to open a chat. Available direct and group history is requested automatically after linking; WhatsApp may provide only a partial archive."
                    : "The WhatsApp Business account is connected. Conversation browsing is not available in this build."
                  : "Connect an eligible WhatsApp Business App account or use the experimental personal QR option."}</p>
                <div className="empty-note">
                  <WifiOff size={15} />
                  <span>{hasConnectedAccount ? "Group history may be partial · no complete archive guarantee" : "No WhatsApp accounts connected"}</span>
                </div>
                {connectedPersonalAccounts.length > 0 && (
                  <button className="compose-empty-button" onClick={() => setNewMessageOpen(true)}>
                    <Send size={14} /> Compose a text message
                  </button>
                )}
              </div>
            )}
            {conversationsError && <p className="account-notice" role="alert">{conversationsError}</p>}
          </aside>

          <section className={`conversation-view ${activeView === "contacts" ? "contacts-active" : ""} ${activeView === "settings" ? "settings-active" : ""}`}>
            {activeView === "settings" ? (
              <div className="settings-page">
                <header className="contacts-header">
                  <div>
                    <p className="eyebrow green">WORKSPACE</p>
                    <h2>Settings</h2>
                    <p>Manage connected WhatsApp accounts and their sync status.</p>
                  </div>
                </header>
                <section className="settings-section" aria-labelledby="connected-accounts-title">
                  <div className="settings-section-heading">
                    <div>
                      <h3 id="connected-accounts-title">Connected accounts</h3>
                      <p>Connection details and account actions are shown here.</p>
                    </div>
                    <button className="contacts-refresh" disabled={!integration?.embeddedSignupConfigured || signupBusy} onClick={() => void handleConnectAccount()}>
                      {signupBusy ? "Connecting…" : "Connect account"}
                    </button>
                  </div>
                  {settingsAccountErrors.map((message) => (
                    <p className="account-notice" role="alert" key={message}>{message}</p>
                  ))}
                  {[...new Set([groupsSyncNotice, historySyncNotice].filter((message): message is string => message !== null))].map((message) => (
                    <p className="account-notice" role="status" key={message}>{message}</p>
                  ))}
                  {accounts.length === 0 ? (
                    <p className="settings-empty">No WhatsApp accounts are connected to this workspace yet.</p>
                  ) : (
                    <div className="settings-account-list">
                      {accounts.map((account) => (
                        <div className="connected-account" key={account.id}>
                          <div className="account-avatar">{(account.profileName ?? account.phoneNumber ?? "W").slice(0, 1).toUpperCase()}</div>
                          <div className="account-details">
                            <strong>{account.profileName ?? account.phoneNumber ?? (account.accountType === "PERSONAL_WHATSAPP_UNOFFICIAL" ? "Personal WhatsApp" : "WhatsApp Business")}</strong>
                            <span>{account.accountType === "PERSONAL_WHATSAPP_UNOFFICIAL" ? "Personal WhatsApp · unofficial" : "WhatsApp Business App"} · {account.historyIsPartial ? "history is partial" : "history sync status unavailable"}</span>
                            {account.phoneNumber && <span>Number · {account.phoneNumber}</span>}
                            <span className={`account-state ${account.status.toLowerCase()}`}>Status · {account.status.toLowerCase()}</span>
                            {account.accountType === "PERSONAL_WHATSAPP_UNOFFICIAL" && (
                              <span>
                                {account.messageHistoryConsentAt
                                  ? "Available chat-history sync consented · provider data may be partial"
                                  : "Chat history is not enabled"}
                              </span>
                            )}
                            {account.synchronizationLogs
                              ?.filter((sync, index, logs) => logs.findIndex((item) => item.kind === sync.kind) === index)
                              .map((sync) => (
                                <span className={sync.state === "FAILED" ? "sync-failed" : "sync-status"} key={`${account.id}-${sync.id ?? sync.kind}`}>
                                  {sync.kind === "history" ? "History" : sync.kind === "groups" ? "Groups" : "Contacts"} sync: {sync.state.toLowerCase()}
                                  {sync.errorCode ? ` · ${sync.errorCode}` : ""}
                                </span>
                              ))}
                          </div>
                          <div className="settings-account-actions">
                            {account.status === "CONNECTED" && account.accountType === "PERSONAL_WHATSAPP_UNOFFICIAL" && (
                              <>
                                <button
                                  className="disconnect-button"
                                  disabled={groupsSyncAccountId === account.id}
                                  onClick={() => void handleSyncGroups(account.id)}
                                  title="Sync groups provided by WhatsApp"
                                >
                                  <RefreshCw size={12} /> {groupsSyncAccountId === account.id ? "Syncing" : "Groups"}
                                </button>
                                <button
                                  className="disconnect-button"
                                  disabled={historySyncBusyAccountId === account.id}
                                  onClick={() => void handleRequestGroupHistory(account.id)}
                                  title="Request the chat history WhatsApp makes available"
                                >
                                  <RefreshCw size={12} /> {historySyncBusyAccountId === account.id ? "Requesting…" : "History"}
                                </button>
                              </>
                            )}
                            <button
                              className="disconnect-button"
                              disabled={account.status === "DISCONNECTED"}
                              onClick={() => void handleDisconnectAccount(account.id)}
                              title="Disconnect this account"
                            >
                              Disconnect
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
                {personalQrEnabled && (
                  <section className="settings-section" aria-labelledby="personal-link-title">
                    <div className="settings-section-heading">
                      <div>
                        <h3 id="personal-link-title">Personal WhatsApp · Experimental</h3>
                        <p>Link with a QR code. WhatsApp may provide only partial history; this unofficial connection may break or be blocked.</p>
                      </div>
                    </div>
                    <label className="personal-consent">
                      <input type="checkbox" checked={personalConsent} onChange={(event) => setPersonalConsent(event.target.checked)} />
                      <span>I own or am authorized to link this account, consent to requesting available chat history and storing direct/group messages, contact identifiers and group names in this workspace, and accept the unofficial integration risks. Media files are fetched from WhatsApp only when opened and are not stored by Relay.</span>
                    </label>
                    {personalError && <p className="form-error signup-error" role="alert">{personalError}</p>}
                    <button className="secondary-button" disabled={!personalConsent || personalBusy} onClick={() => void handleStartPersonalConnection()}>
                      {personalBusy ? "Starting…" : "Link personal WhatsApp with QR"}
                    </button>
                  </section>
                )}
              </div>
            ) : activeView === "contacts" ? (
              <div className="contacts-page">
                <header className="contacts-header">
                  <div>
                    <button className="contacts-back" onClick={() => setActiveView("inbox")}>Back to inbox</button>
                    <p className="eyebrow green">ADDRESS BOOK</p>
                    <h2>Contacts</h2>
                    <p>Only contacts WhatsApp provides are shown here; the list may be incomplete.</p>
                  </div>
                  <button className="contacts-refresh" onClick={() => setContactsRefreshVersion((version) => version + 1)} disabled={contactsLoading}>
                    Refresh
                  </button>
                </header>

                {personalAccountsNeedingContactConsent.length > 0 && (
                  <div className="contact-consent-panel">
                    <strong>Enable personal WhatsApp contact sync</strong>
                    <p>Contacts shared by the unofficial adapter will be stored in this private workspace. WhatsApp may provide only a partial list.</p>
                    <label className="contact-consent">
                      <input
                        type="checkbox"
                        checked={contactsConsentChecked}
                        onChange={(event) => setContactsConsentChecked(event.target.checked)}
                      />
                      <span>I consent to storing the available contacts for my linked personal WhatsApp account.</span>
                    </label>
                    {personalAccountsNeedingContactConsent.map((account) => (
                      <button
                        className="secondary-button"
                        key={account.id}
                        disabled={!contactsConsentChecked || contactsConsentBusyAccountId === account.id}
                        onClick={() => void handleGrantContactsConsent(account.id)}
                      >
                        {contactsConsentBusyAccountId === account.id ? "Enabling…" : `Enable for ${account.profileName ?? account.phoneNumber ?? "Personal WhatsApp"}`}
                      </button>
                    ))}
                  </div>
                )}

                {personalAccountsWithContactConsent.map((account) => (
                  <div className="contact-sync-status" key={account.id}>
                    <span>Contact sync enabled for {account.profileName ?? account.phoneNumber ?? "Personal WhatsApp"} · data may be partial</span>
                    <button
                      disabled={contactsSyncBusyAccountId === account.id}
                      onClick={() => void handleSyncContacts(account.id)}
                    >
                      {contactsSyncBusyAccountId === account.id ? "Syncing…" : "Sync now"}
                    </button>
                    <button
                      disabled={contactsConsentBusyAccountId === account.id || contactsSyncBusyAccountId === account.id}
                      onClick={() => void handleRevokeContactsConsent(account.id)}
                    >
                      {contactsConsentBusyAccountId === account.id ? "Stopping…" : "Stop sync & delete"}
                    </button>
                  </div>
                ))}

                <div className="contacts-toolbar">
                  <label className="contact-search">
                    <Search size={16} />
                    <input
                      type="search"
                      maxLength={100}
                      value={contactsQuery}
                      onChange={(event) => setContactsQuery(event.target.value)}
                      placeholder="Search contacts"
                      aria-label="Search contacts"
                    />
                  </label>
                </div>

                {contactsError && <p className="account-notice" role="alert">{contactsError}</p>}
                {contactsSyncNotice && <p className="account-notice" role="status">{contactsSyncNotice}</p>}
                {contactsLoading ? (
                  <p className="contacts-empty">Loading contacts…</p>
                ) : contacts.length > 0 ? (
                  <div className="contacts-list">
                    {contacts.map((contact) => {
                      const canOpenConversation = contact.whatsappAccount.accountType === "PERSONAL_WHATSAPP_UNOFFICIAL"
                        && Boolean(contact.phoneNumber)
                        && accounts.some((account) => account.id === contact.whatsappAccount.id && account.status === "CONNECTED");
                      return (
                        <button
                          type="button"
                          className="contact-row"
                          key={contact.id}
                          onClick={() => void handleOpenContactConversation(contact)}
                          disabled={!canOpenConversation || openingConversationContactId === contact.id}
                          title={canOpenConversation ? "Open chat" : "A connected personal account and phone number are required"}
                        >
                          <span className="contact-avatar">
                            {(contact.displayName ?? contact.phoneNumber ?? "C").slice(0, 1).toUpperCase()}
                          </span>
                          <span className="contact-details">
                            <strong>{contact.displayName ?? contact.phoneNumber ?? "Unnamed contact"}</strong>
                            <span>{contact.phoneNumber ?? "Number not provided by WhatsApp"}</span>
                          </span>
                          <span className="contact-account-label">
                            {contact.whatsappAccount.profileName
                              ?? contact.whatsappAccount.phoneNumber
                              ?? (contact.whatsappAccount.accountType === "PERSONAL_WHATSAPP_UNOFFICIAL" ? "Personal WhatsApp" : "WhatsApp Business")}
                          </span>
                          <span className="contact-open-action">
                            {openingConversationContactId === contact.id ? "Opening…" : canOpenConversation ? "Open chat" : "Unavailable"}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <p className="contacts-empty">
                    {contactsQuery.trim()
                      ? "No synced contacts match this search."
                      : "No contacts have been provided by WhatsApp yet. Available contacts are partial; this app does not create sample contacts."}
                  </p>
                )}
                {contactsNextCursor && (
                  <button className="contacts-load-more" onClick={() => void handleLoadMoreContacts()} disabled={contactsLoadingMore}>
                    {contactsLoadingMore ? "Loading…" : "Load more contacts"}
                  </button>
                )}
              </div>
            ) : selectedConversation ? (
              <div className="chat-panel">
                <header className="chat-toolbar">
                  <button
                    type="button"
                    className="chat-back"
                    aria-label="Back to chats"
                    onClick={() => {
                      setSelectedConversation(null);
                      setChatMessages([]);
                      setChatDraft("");
                      setChatAttachment(null);
                      setEmojiPickerOpen(false);
                    }}
                  >
                    <ArrowLeft size={18} />
                  </button>
                  <div className={`chat-contact-avatar ${selectedConversation.type === "GROUP" ? "group-avatar" : ""}`}>
                    {selectedConversation.type === "GROUP"
                      ? <UsersRound size={17} />
                      : (selectedConversation.displayName ?? selectedConversation.phoneNumber).slice(0, 1).toUpperCase()}
                  </div>
                  <div className="chat-contact-details">
                    <strong>{selectedConversation.displayName ?? selectedConversation.phoneNumber}</strong>
                    <span>{selectedConversation.type === "GROUP"
                      ? "Group · imported history and live messages, where available"
                      : selectedWhatsAppAccount?.status === "CONNECTED" ? "Connected · new replies update live" : "Account disconnected"}</span>
                  </div>
                  {selectedConversation.type === "DIRECT" && <span className="chat-phone-number">{selectedConversation.phoneNumber}</span>}
                  <button
                    className="chat-history-sync-button"
                    aria-label="Request available chat history"
                    title="Request the chat history WhatsApp makes available"
                    disabled={selectedWhatsAppAccount?.status !== "CONNECTED" || historySyncBusyAccountId === selectedConversation.accountId}
                    onClick={() => void handleRequestGroupHistory(selectedConversation.accountId)}
                  >
                    <RefreshCw size={13} />
                    {historySyncBusyAccountId === selectedConversation.accountId ? "Requesting…" : "History"}
                  </button>
                  <button
                    className={`icon-button chat-pin-button ${selectedConversation.isPinned ? "active" : ""}`}
                    aria-label={selectedConversation.isPinned ? "Remove from favourites" : "Add to favourites"}
                    title={selectedConversation.isPinned ? "Remove from favourites" : "Add to favourites"}
                    disabled={pinBusyConversationId === selectedConversation.id}
                    onClick={() => void handleToggleConversationPin()}
                  >
                    <Star size={17} fill={selectedConversation.isPinned ? "currentColor" : "none"} />
                  </button>
                </header>

                <div className="chat-history" aria-live="polite">
                  <p className="chat-history-note">WhatsApp may provide only partial chat history. Relay shows messages it has imported and new messages received while connected.</p>
                  {historySyncNotice && (
                    <p className="sync-status" role="status">{historySyncNotice}</p>
                  )}
                  {historySyncError && (
                    <p className="message-feedback error" role="alert">{historySyncError}</p>
                  )}
                  {chatMessagesNextCursor && (
                    <button className="load-older-messages" onClick={() => void handleLoadOlderMessages()} disabled={chatMessagesLoading}>
                      {chatMessagesLoading ? "Loading…" : "Load older messages"}
                    </button>
                  )}
                  {selectedWhatsAppAccount?.messageHistoryConsentAt
                    && selectedWhatsAppAccount.status === "CONNECTED"
                    && !chatMessagesNextCursor
                    && chatMessages.length > 0 && (
                      <button className="load-older-messages" onClick={() => void handleRequestOlderGroupHistory()} disabled={olderGroupHistoryBusy}>
                        {olderGroupHistoryBusy ? "Requesting…" : "Request older messages from WhatsApp"}
                      </button>
                    )}
                  {olderGroupHistoryNotice && <p className="sync-status" role="status">{olderGroupHistoryNotice}</p>}
                  {olderGroupHistoryError && <p className="message-feedback error" role="alert">{olderGroupHistoryError}</p>}
                  {chatMessagesError && <p className="message-feedback error" role="alert">{chatMessagesError}</p>}
                  {chatMessagesLoading && chatMessages.length === 0 ? (
                    <p className="chat-empty">Loading messages…</p>
                  ) : chatMessages.length > 0 ? (
                    <div className="chat-message-list">
                      {chatMessages.map((message, index) => {
                        const messageDate = formatMessageDate(message.sentAt);
                        const previousDate = index > 0 ? formatMessageDate(chatMessages[index - 1].sentAt) : "";
                        const isOutbound = message.direction === "OUTBOUND";
                        const isInlineMedia = message.type === "IMAGE" || message.type === "VIDEO" || message.type === "STICKER";
                        const attachment = message.attachments[0];
                        return (
                          <div className="chat-message-group" key={message.id}>
                            {messageDate && messageDate !== previousDate && (
                              <div className="chat-date-separator"><span>{messageDate}</span></div>
                            )}
                            <article className={`chat-bubble ${isOutbound ? "outbound" : "inbound"} ${isInlineMedia ? "chat-bubble-media" : ""}`}>
                              {selectedConversation.type === "GROUP" && !isOutbound && message.senderName && (
                                <span className="group-message-sender">{message.senderName}</span>
                              )}
                              {message.type !== "TEXT" && !isInlineMedia && (
                                <div className="message-attachment-label">
                                  <Paperclip size={13} />
                                  {attachment?.fileName ?? getMessageTypeLabel(message.type)}
                                </div>
                              )}
                              {attachment && (
                                <MessageMediaPreview
                                  key={`${message.id}:${attachment.mediaVersion ?? "none"}`}
                                  accountId={selectedConversation.accountId}
                                  messageId={message.id}
                                  direction={message.direction}
                                  type={message.type}
                                  attachment={attachment}
                                  onRequestMedia={handleRequestMessageMedia}
                                />
                              )}
                              {message.body && <p>{message.body}</p>}
                              <footer>
                                {message.providerErrorCode
                                  ? <span className="message-unconfirmed" title="Check WhatsApp before attempting to resend">Not confirmed</span>
                                  : isOutbound && <span className="message-sent-status" title="Accepted by WhatsApp">✓</span>}
                                <time>{formatMessageTime(message.sentAt)}</time>
                              </footer>
                              <div className="message-reaction-line">
                                {message.reactions.map((reaction) => (
                                  <button
                                    className={`message-reaction-badge ${reaction.reactedByMe ? "selected" : ""}`}
                                    key={reaction.emoji}
                                    aria-label={`${reaction.emoji}, ${reaction.count} reactions${reaction.reactedByMe ? ", yours" : ""}`}
                                    title={reaction.reactedByMe ? "Remove your reaction" : "React with this emoji"}
                                    disabled={messageReactionBusyId !== null}
                                    onClick={() => void handleMessageReaction(
                                      message.id,
                                      reaction.reactedByMe ? "" : reaction.emoji
                                    )}
                                  >
                                    <span>{reaction.emoji}</span>
                                    <span>{reaction.count}</span>
                                  </button>
                                ))}
                                <div className="message-reaction-picker-wrap">
                                  <button
                                    className="message-reaction-add"
                                    aria-label="Add reaction"
                                    title="Add reaction"
                                    disabled={messageReactionBusyId !== null}
                                    onClick={() => setMessageReactionPickerId((current) => (
                                      current === message.id ? null : message.id
                                    ))}
                                  >
                                    <SmilePlus size={14} />
                                  </button>
                                  {messageReactionPickerId === message.id && (
                                    <div className="message-reaction-picker" role="group" aria-label="Choose a reaction">
                                      {MESSAGE_REACTION_EMOJIS.map((emoji) => (
                                        <button
                                          key={emoji}
                                          aria-label={`React with ${emoji}`}
                                          disabled={messageReactionBusyId !== null}
                                          onClick={() => void handleMessageReaction(message.id, emoji)}
                                        >
                                          {emoji}
                                        </button>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              </div>
                              {messageReactionError?.messageId === message.id && (
                                <p className="message-reaction-error" role="alert">{messageReactionError.text}</p>
                              )}
                            </article>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="chat-empty">{selectedConversation.type === "GROUP"
                      ? "No group messages are available yet. Select History above to request what WhatsApp can provide; it may be partial."
                      : "No messages are available yet. Request available history or send a message here."}</p>
                  )}
                </div>

                <div className="chat-composer-wrap">
                  {chatSendError && <p className="message-feedback error" role="alert">{chatSendError}</p>}
                  {selectedConversation.type === "GROUP" && (
                    <p className="message-risk-note">Messages and attachments sent here go to everyone in this WhatsApp group. Only share content you intend all participants to receive.</p>
                  )}
                  {chatAttachment && (
                    <div className="chat-attachment-preview">
                      <Paperclip size={13} />
                      <span>{chatAttachment.name} · {(chatAttachment.size / 1024 / 1024).toFixed(1)} MB</span>
                      <button type="button" aria-label="Remove attachment" onClick={() => {
                        setChatAttachment(null);
                        setChatSendError(null);
                      }}>×</button>
                    </div>
                  )}
                  {voiceRecording && (
                    <div className="voice-recording-status" role="status" aria-live="polite">
                      <span className="voice-recording-indicator" />
                      Recording voice message · {Math.floor(recordingSeconds / 60)}:{String(recordingSeconds % 60).padStart(2, "0")}
                      <button type="button" onClick={() => stopVoiceRecording(true)}>Cancel</button>
                    </div>
                  )}
                  {voicePreparing && (
                    <p className="voice-recording-status" role="status" aria-live="polite">
                      Preparing an Ogg Opus voice note for WhatsApp…
                    </p>
                  )}
                  {emojiPickerOpen && (
                    <div className="emoji-picker-popover">
                      <EmojiPicker
                        onEmojiClick={(emoji) => setChatDraft((current) => `${current}${emoji.emoji}`)}
                        width="min(320px, calc(100vw - 32px))"
                        height={360}
                      />
                    </div>
                  )}
                  {templatePickerOpen && (
                    <div className="quick-reply-picker" id="quick-reply-picker" role="dialog" aria-label="Company quick reply templates">
                      <div className="quick-reply-picker-heading">
                        <span className="quick-reply-picker-icon"><FileText size={17} /></span>
                        <div>
                          <strong>Message templates</strong>
                          <span>Select a quick reply to add it to your message.</span>
                        </div>
                        <button type="button" aria-label="Close templates" onClick={() => setTemplatePickerOpen(false)}><X size={15} /></button>
                      </div>
                      {quickReplyTemplatesLoading
                        ? <p className="quick-reply-picker-empty">Loading templates…</p>
                        : quickReplyTemplatesError
                          ? <p className="quick-reply-picker-error" role="alert">{quickReplyTemplatesError}</p>
                          : quickReplyTemplates.length === 0
                            ? <p className="quick-reply-picker-empty">Your Admin has not created any templates yet.</p>
                            : <div className="quick-reply-picker-list">
                                {quickReplyTemplates.map((template) => (
                                  <button
                                    type="button"
                                    className="quick-reply-option"
                                    key={template.id}
                                    onClick={() => {
                                      setChatDraft((current) => current.trim()
                                        ? `${current}${current.endsWith("\n") ? "" : "\n"}${template.body}`
                                        : template.body);
                                      setTemplatePickerOpen(false);
                                      setChatSendError(null);
                                    }}
                                  >
                                    <span className="quick-reply-option-icon"><MessageCircle size={16} /></span>
                                    <span className="quick-reply-option-copy">
                                      <strong>{template.name}</strong>
                                      <span>{template.body}</span>
                                    </span>
                                    <span className="quick-reply-option-action">Use</span>
                                  </button>
                                ))}
                              </div>}
                    </div>
                  )}
                  {attachmentMenuOpen && (
                    <div className="attachment-picker-menu" id="attachment-picker-menu" role="group" aria-label="Choose attachment type">
                      <button type="button" onClick={() => imageInputRef.current?.click()}>
                        <ImageIcon size={16} /> Image
                      </button>
                      <button type="button" onClick={() => videoInputRef.current?.click()}>
                        <Video size={16} /> Video
                      </button>
                      <button type="button" onClick={() => documentInputRef.current?.click()}>
                        <FileText size={16} /> Document
                      </button>
                    </div>
                  )}
                  <input
                    ref={imageInputRef}
                    className="chat-file-input"
                    type="file"
                    accept={CHAT_IMAGE_MIME_TYPES.join(",")}
                    disabled={chatSending || voicePreparing || selectedWhatsAppAccount?.status !== "CONNECTED"}
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0] ?? null;
                      event.currentTarget.value = "";
                      handleChatAttachmentSelection(file);
                    }}
                  />
                  <input
                    ref={videoInputRef}
                    className="chat-file-input"
                    type="file"
                    accept={CHAT_VIDEO_MIME_TYPES.join(",")}
                    disabled={chatSending || voicePreparing || selectedWhatsAppAccount?.status !== "CONNECTED"}
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0] ?? null;
                      event.currentTarget.value = "";
                      handleChatAttachmentSelection(file);
                    }}
                  />
                  <input
                    ref={documentInputRef}
                    className="chat-file-input"
                    type="file"
                    accept={CHAT_DOCUMENT_MIME_TYPES.join(",")}
                    disabled={chatSending || voicePreparing || selectedWhatsAppAccount?.status !== "CONNECTED"}
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0] ?? null;
                      event.currentTarget.value = "";
                      handleChatAttachmentSelection(file);
                    }}
                  />
                  <form className="chat-composer" onSubmit={(event) => void handleSendChatMessage(event)}>
                    <button
                      type="button"
                      className="composer-tool"
                      title="Choose emoji"
                      aria-label="Choose emoji"
                      onClick={() => {
                        setEmojiPickerOpen((open) => !open);
                        setTemplatePickerOpen(false);
                        setAttachmentMenuOpen(false);
                      }}
                      disabled={chatSending || voiceRecording || voiceRecordingStarting || voicePreparing || selectedWhatsAppAccount?.status !== "CONNECTED"}
                    >
                      <Smile size={17} />
                    </button>
                    <button
                      type="button"
                      className="composer-tool"
                      title="Choose a company template"
                      aria-label="Choose a company template"
                      aria-haspopup="dialog"
                      aria-expanded={templatePickerOpen}
                      aria-controls="quick-reply-picker"
                      onClick={() => {
                        const opening = !templatePickerOpen;
                        setTemplatePickerOpen(opening);
                        setEmojiPickerOpen(false);
                        setAttachmentMenuOpen(false);
                        if (opening) {
                          setQuickReplyTemplatesLoading(true);
                          setQuickReplyTemplatesError(null);
                          void fetchQuickReplyTemplates()
                            .then(setQuickReplyTemplates)
                            .catch((error: unknown) => {
                              setQuickReplyTemplatesError(error instanceof Error ? error.message : "Could not load company quick replies.");
                            })
                            .finally(() => setQuickReplyTemplatesLoading(false));
                        }
                      }}
                      disabled={chatSending || voiceRecording || voiceRecordingStarting || voicePreparing || selectedWhatsAppAccount?.status !== "CONNECTED"}
                    >
                      <FileText size={17} />
                    </button>
                    <button
                      type="button"
                      className="composer-tool"
                      title="Choose image, video or document"
                      aria-label="Choose image, video or document"
                      aria-haspopup="true"
                      aria-expanded={attachmentMenuOpen}
                      aria-controls="attachment-picker-menu"
                      onClick={() => {
                        setAttachmentMenuOpen((open) => !open);
                        setEmojiPickerOpen(false);
                        setTemplatePickerOpen(false);
                      }}
                      disabled={chatSending || voiceRecording || voiceRecordingStarting || voicePreparing || selectedWhatsAppAccount?.status !== "CONNECTED"}
                    >
                      <Paperclip size={17} />
                    </button>
                    <textarea
                      rows={2}
                      maxLength={chatAttachment ? 1024 : 4096}
                      placeholder={selectedConversation.type === "GROUP"
                        ? "Type a message to this group"
                        : selectedWhatsAppAccount?.status === "CONNECTED" ? "Type a message" : "Reconnect WhatsApp to send"}
                      aria-label="Message"
                      value={chatDraft}
                      onChange={(event) => setChatDraft(event.target.value)}
                      onFocus={() => {
                        setEmojiPickerOpen(false);
                        setAttachmentMenuOpen(false);
                        setTemplatePickerOpen(false);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && !event.shiftKey) {
                          event.preventDefault();
                          event.currentTarget.form?.requestSubmit();
                        }
                      }}
                      disabled={chatSending || voiceRecording || voiceRecordingStarting || voicePreparing || selectedWhatsAppAccount?.status !== "CONNECTED"}
                    />
                    <button
                      type="button"
                      className={`composer-tool voice-record-button ${voiceRecording ? "recording" : ""}`}
                      title={voicePreparing ? "Preparing voice note" : voiceRecordingStarting ? "Starting recording" : voiceRecording ? "Stop recording" : "Record voice message"}
                      aria-label={voicePreparing ? "Preparing voice note" : voiceRecordingStarting ? "Starting recording" : voiceRecording ? "Stop recording" : "Record voice message"}
                      onClick={() => void handleVoiceRecordButton()}
                      disabled={chatSending || voiceRecordingStarting || voicePreparing || (!!chatAttachment && !voiceRecording) || selectedWhatsAppAccount?.status !== "CONNECTED"}
                    >
                      {voiceRecording ? <Square size={16} fill="currentColor" /> : <Mic size={17} />}
                    </button>
                    <button
                      type="submit"
                      className="chat-send-button"
                      aria-label="Send message"
                      title="Send message"
                      disabled={chatSending || voiceRecording || voiceRecordingStarting || voicePreparing || selectedWhatsAppAccount?.status !== "CONNECTED" || (!chatDraft.trim() && !chatAttachment)}
                    >
                      <Send size={17} />
                    </button>
                  </form>
                  <p className="chat-composer-hint">Images, videos, voice messages and documents up to 16 MB · Enter to send · Shift + Enter for a new line</p>
                </div>
              </div>
            ) : (
              <>
            <div className="conversation-toolbar">
              <div className="toolbar-placeholder" />
              <button className="icon-button" aria-label="Conversation options"><MoreHorizontal size={19} /></button>
            </div>
            <div className="welcome-card">
              <div className="welcome-illustration">
                <div className="illustration-orbit orbit-one" />
                <div className="illustration-orbit orbit-two" />
                <div className="illustration-center"><MessageCircle size={30} strokeWidth={1.7} /></div>
                <div className="illustration-dot dot-one"><Check size={12} /></div>
                <div className="illustration-dot dot-two"><span /></div>
              </div>
              <p className="eyebrow green">YOUR MESSAGING DESK</p>
              <h2>Make room for<br />better conversations.</h2>
              <p className="welcome-copy">Connect an eligible WhatsApp Business App account through Meta's official onboarding. This is not a personal-account QR pairing flow.</p>
              <p className="capability-note">Coexistence does not sync group chats, calls, or several WhatsApp Business App features.</p>
              <div className={`setup-status ${loadError ? "error" : ""}`}>
                <span className="status-indicator" />
                <span>{setupStatusLabel}</span>
              </div>
              <label className="consent-checkbox">
                <input type="checkbox" checked={historyConsent} onChange={(event) => setHistoryConsent(event.target.checked)} />
                <span>I consent to share supported WhatsApp Business contacts and available message history through Meta's Coexistence flow.</span>
              </label>
              {signupError && <p className="form-error signup-error" role="alert">{signupError}</p>}
              <button className="primary-button" disabled={!integration?.embeddedSignupConfigured || signupBusy} onClick={() => void handleConnectAccount()}>
                {signupBusy ? "Opening Meta…" : configured ? "Continue with Meta" : "Set up WhatsApp Business"}
                <ArrowUpRight size={16} />
              </button>
              <span className="setup-hint">{configured ? "Meta will authenticate your business and report the actual connection result." : "Meta Business Platform setup is required before connecting."}</span>
              <div className="personal-link-cta">
                <p className="eyebrow">PERSONAL WHATSAPP · EXPERIMENTAL</p>
                <p>After linking, Relay requests available contacts, groups and direct/group chat history automatically. WhatsApp may provide only part of the history. This unofficial connection may break or be blocked.</p>
                {personalQrEnabled ? (
                  <>
                    <label className="personal-consent">
                      <input type="checkbox" checked={personalConsent} onChange={(event) => setPersonalConsent(event.target.checked)} />
                      <span>I own or am authorized to link this account, consent to requesting available chat history and storing direct/group messages, contact identifiers and group names in this workspace, and accept the unofficial integration risks. WhatsApp may provide only partial history; media files are fetched only when opened and are not stored by Relay.</span>
                    </label>
                    {personalError && <p className="form-error signup-error" role="alert">{personalError}</p>}
                    <button className="secondary-button" disabled={!personalConsent || personalBusy} onClick={() => void handleStartPersonalConnection()}>
                      {personalBusy ? "Starting…" : "Link personal WhatsApp with QR"}
                    </button>
                  </>
                ) : (
                  <span className="setup-hint">This experimental option is disabled by the server.</span>
                )}
              </div>
            </div>
              </>
            )}
            {personalDialogOpen && personalAccountId && (
              <div className="qr-overlay" role="dialog" aria-modal="true" aria-labelledby="personal-qr-title">
                <div className="qr-dialog">
                  <p className="eyebrow">EXPERIMENTAL LINKED DEVICE</p>
                  <h3 id="personal-qr-title">Link personal WhatsApp</h3>
                  <p>On your phone, open WhatsApp → Settings → Linked Devices → Link a Device, then scan this QR. Never share it with anyone.</p>
                  {personalState?.status === "qr" && personalState.qr
                    ? <QRCodeSVG value={personalState.qr} size={232} level="M" />
                    : <div className="qr-waiting">{personalState?.status === "connected" ? "WhatsApp linked successfully." : personalState?.message ?? "Preparing a secure QR code…"}</div>}
                  {personalState?.status === "connected" && (
                    <p className="personal-success">{personalState.profileName ?? personalState.phoneNumber ?? "Personal WhatsApp"} is linked. Relay is requesting the available chat history; WhatsApp may provide only part of it.</p>
                  )}
                  {personalState?.message && personalState.status !== "connected" && (
                    <p className="form-error signup-error" role="alert">{personalState.message}</p>
                  )}
                  {personalState?.status === "connected"
                    ? <button className="secondary-button" onClick={() => setPersonalDialogOpen(false)}>Close</button>
                    : <button className="secondary-button" disabled={personalBusy} onClick={() => void handleCancelPersonalConnection()}>
                        {personalBusy ? "Cancelling…" : "Cancel QR connection"}
                      </button>}
                </div>
              </div>
            )}
            {activeView === "inbox" && !selectedConversation && <div className="bottom-hint"><span className="green-dot" /> New messages update from the connected provider</div>}
          </section>
        </div>
        {newMessageOpen && (
          <div className="message-overlay" role="presentation" onMouseDown={(event) => {
            if (event.target === event.currentTarget && !sendMessageBusy) setNewMessageOpen(false);
          }}>
            <form className="message-dialog" role="dialog" aria-modal="true" aria-labelledby="message-dialog-title" onSubmit={(event) => void handleSendTextMessage(event)}>
              <header className="message-dialog-header">
                <div>
                  <p className="eyebrow green">PERSONAL WHATSAPP · EXPERIMENTAL</p>
                  <h2 id="message-dialog-title">New text message</h2>
                </div>
                <button type="button" className="message-close" aria-label="Close composer" disabled={sendMessageBusy} onClick={() => setNewMessageOpen(false)}>×</button>
              </header>

              {connectedPersonalAccounts.length > 1 && (
                <label className="message-field">
                  <span>Send from</span>
                  <select value={sendAccountId} onChange={(event) => setSendAccountId(event.target.value)} disabled={sendMessageBusy} required>
                    {connectedPersonalAccounts.map((account) => (
                      <option key={account.id} value={account.id}>
                        {account.profileName ?? account.phoneNumber ?? "Personal WhatsApp"}
                        {account.phoneNumber ? ` · ${account.phoneNumber}` : ""}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <label className="message-field">
                <span>Choose a synced contact</span>
                <input
                  type="search"
                  autoComplete="off"
                  maxLength={100}
                  placeholder="Search contacts by name or number"
                  value={sendContactsQuery}
                  onChange={(event) => setSendContactsQuery(event.target.value)}
                  disabled={sendMessageBusy}
                  aria-label="Search synced contacts"
                />
              </label>
              {sendContactsLoading ? (
                <p className="recipient-search-status">Searching contacts…</p>
              ) : sendAccountContacts.length > 0 ? (
                <div className="recipient-results" aria-label="Synced contact results">
                  {sendAccountContacts.slice(0, 8).map((contact) => {
                    const digits = contact.phoneNumber?.replace(/\D/g, "") ?? "";
                    const recipientNumber = /^\+[1-9]\d{7,14}$/.test(`+${digits}`) ? `+${digits}` : "";
                    return (
                      <button
                        type="button"
                        className={`recipient-option ${recipientNumber && recipientNumber === sendRecipientNumber ? "selected" : ""}`}
                        key={contact.id}
                        disabled={!recipientNumber || sendMessageBusy}
                        onClick={() => setSendRecipientNumber(recipientNumber)}
                      >
                        <span>{contact.displayName ?? contact.phoneNumber ?? "Unnamed contact"}</span>
                        <small>{contact.phoneNumber ?? "Number not provided by WhatsApp"}</small>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className="recipient-search-status">
                  {sendContactsError ?? (sendContactsQuery.trim() ? "No synced contacts match. You can enter a number below." : "No synced contacts are available for this account; enter a number below.")}
                </p>
              )}

              <label className="message-field">
                <span>Recipient phone number</span>
                <input
                  type="tel"
                  inputMode="tel"
                  autoComplete="off"
                  maxLength={16}
                  placeholder="+15551234567"
                  value={sendRecipientNumber}
                  onChange={(event) => setSendRecipientNumber(event.target.value)}
                  disabled={sendMessageBusy}
                  aria-describedby="recipient-help"
                  required
                />
                <small id="recipient-help">Include + and the country code. WhatsApp will check whether the number is registered.</small>
              </label>

              <label className="message-field">
                <span>Message</span>
                <textarea
                  rows={5}
                  maxLength={4096}
                  placeholder="Write your message"
                  value={sendMessageBody}
                  onChange={(event) => setSendMessageBody(event.target.value)}
                  disabled={sendMessageBusy}
                  required
                />
                <small className="message-character-count">{sendMessageBody.length}/4096</small>
              </label>

              <p className="message-risk-note">This uses the experimental unofficial personal-account connection. Press Send only for the recipient and text shown. Image and document sending is available inside an open chat; delivery/read status is not reported.</p>
              {sendMessageError && <p className="message-feedback error" role="alert">{sendMessageError}</p>}
              {sendMessageNotice && <p className="message-feedback success" role="status">{sendMessageNotice}</p>}

              <footer className="message-dialog-footer">
                <button type="button" className="message-cancel" disabled={sendMessageBusy} onClick={() => setNewMessageOpen(false)}>Cancel</button>
                <button className="message-send" type="submit" disabled={sendMessageBusy || !sendAccountId || !sendRecipientNumber.trim() || !sendMessageBody.trim()}>
                  <Send size={14} /> {sendMessageBusy ? "Sending…" : "Send message"}
                </button>
              </footer>
            </form>
          </div>
        )}
      </section>
    </main>
  );
}
