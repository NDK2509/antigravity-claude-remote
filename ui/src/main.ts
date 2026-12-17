import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import {
  ICON_ALERT,
  ICON_ARROW_DOWN,
  ICON_BRIDGE,
  ICON_CHECK,
  ICON_CHEVRON,
  ICON_CHEVRON_DOWN,
  ICON_CLOSE,
  ICON_COPY,
  ICON_FOLDER,
  ICON_MODE_ACCEPT_EDITS,
  ICON_MODE_BYPASS,
  ICON_MODE_DEFAULT,
  ICON_MODE_PLAN,
  ICON_MODEL,
  ICON_MODEL_HAIKU,
  ICON_MODEL_OPUS,
  ICON_MODEL_SONNET,
  ICON_PLUS,
  ICON_REFRESH,
  ICON_SEARCH,
  ICON_SEND,
  ICON_SIDEBAR,
  ICON_SPARKLES,
  ICON_STOP,
} from "./icons.js";
import { renderMarkdownSafe } from "./markdown.js";

type PermissionMode = "acceptEdits" | "plan" | "default" | "bypassPermissions";
type SessionStatus = "running" | "waiting" | "idle" | "stopped" | "error";
type SessionFilter = "all" | "active" | "waiting";

interface SessionSummary {
  sessionId: string;
  name: string;
  cwd: string;
  status: SessionStatus;
  waitingFor?: string;
  kind: "interactive" | "background" | "managed";
  model?: string;
  startedAt: number;
  pid?: number;
  transcriptPath?: string;
  transcriptExists: boolean;
  transcriptSizeBytes?: number;
}

interface TranscriptToolCall {
  id?: string;
  name: string;
  inputSummary?: string;
  output?: string;
  isError?: boolean;
  isTruncated?: boolean;
}

interface TranscriptTurn {
  id: string;
  lineNumber: number;
  role: "user" | "assistant";
  timestamp?: string;
  text: string;
  toolCalls: TranscriptToolCall[];
  isTruncated: boolean;
}

interface TranscriptResponse {
  sessionId: string;
  transcriptPath?: string;
  turns: TranscriptTurn[];
  hasMore: boolean;
  nextBeforeLine?: number;
  totalLines: number;
  payloadTruncated: boolean;
}

interface BufferedEvent {
  cursor: number;
  timestamp: number;
  type: string;
  subtype?: string;
  sessionId?: string;
  textDelta?: string;
  toolUse?: {
    id?: string;
    name: string;
    inputSummary?: string;
  };
  toolResult?: {
    toolUseId?: string;
    output: string;
    isError?: boolean;
    isTruncated?: boolean;
  };
  result?: {
    resultText: string;
    isError: boolean;
    costUsd?: number;
    durationMs?: number;
  };
}

interface PollEventsResult {
  sessionId: string;
  events: BufferedEvent[];
  nextCursor: number;
  status: SessionStatus;
  waitingFor?: string;
  managed?: boolean;
}

interface StopSessionResult {
  sessionId: string;
  stopped: boolean;
  method: "sigint" | "sigterm" | "claude_stop" | "not_running";
  status: SessionStatus;
  message: string;
}

interface ClaudeModelInfo {
  value: string;
  resolvedModel?: string;
  displayName: string;
  description?: string;
  supportsEffort?: boolean;
  supportedEffortLevels?: string[];
  supportsAdaptiveThinking?: boolean;
  supportsFastMode?: boolean;
  supportsAutoMode?: boolean;
  supportsThinkingOff?: boolean;
}

interface ListModelsResult {
  models: ClaudeModelInfo[];
  source: "claude_cli" | "fallback";
  fetchedAt: number;
  error?: string;
}

interface OpenConsolePayload {
  sessions?: SessionSummary[];
  selectedSessionId?: string | null;
  requestedCwd?: string | null;
  models?: ClaudeModelInfo[];
}

// DOM refs
const consoleShell = document.getElementById("app") as HTMLDivElement;
const sidebarBackdrop = document.getElementById("sidebar-backdrop") as HTMLDivElement;
const brandIcon = document.getElementById("brand-icon") as HTMLSpanElement;
const sessionCount = document.getElementById("session-count") as HTMLSpanElement;
const sidebarNewBtn = document.getElementById("sidebar-new-btn") as HTMLButtonElement;
const sidebarCloseBtn = document.getElementById("sidebar-close-btn") as HTMLButtonElement;
const searchIcon = document.getElementById("search-icon") as HTMLSpanElement;
const sessionSearch = document.getElementById("session-search") as HTMLInputElement;
const sessionFilterBar = document.getElementById("session-filter-bar") as HTMLDivElement;
const sessionListEl = document.getElementById("session-list") as HTMLDivElement;

const sidebarToggleBtn = document.getElementById("sidebar-toggle-btn") as HTMLButtonElement;
const activeSessionName = document.getElementById("active-session-name") as HTMLSpanElement;
const statusBadge = document.getElementById("status-badge") as HTMLSpanElement;
const statusText = document.getElementById("status-text") as HTMLSpanElement;
const refreshBtn = document.getElementById("refresh-btn") as HTMLButtonElement;
const newSessionBtn = document.getElementById("new-session-btn") as HTMLButtonElement;
const newBtnIcon = document.getElementById("new-btn-icon") as HTMLSpanElement;
const stopBtn = document.getElementById("stop-btn") as HTMLButtonElement;
const stopBtnIcon = document.getElementById("stop-btn-icon") as HTMLSpanElement;

const cwdBtn = document.getElementById("cwd-btn") as HTMLButtonElement;
const cwdIcon = document.getElementById("cwd-icon") as HTMLSpanElement;
const cwdDisplay = document.getElementById("cwd-display") as HTMLSpanElement;
const sessionIdBtn = document.getElementById("session-id-btn") as HTMLButtonElement;
const sessionIdDisplay = document.getElementById("session-id-display") as HTMLSpanElement;
const sessionKindPill = document.getElementById("session-kind-pill") as HTMLSpanElement;
const waitingPill = document.getElementById("waiting-pill") as HTMLSpanElement;

const errorBanner = document.getElementById("error-banner") as HTMLDivElement;
const errorIcon = document.getElementById("error-icon") as HTMLSpanElement;
const errorBannerText = document.getElementById("error-banner-text") as HTMLSpanElement;
const errorDismissBtn = document.getElementById("error-dismiss-btn") as HTMLButtonElement;

const transcriptPane = document.getElementById("transcript-pane") as HTMLElement;
const loadEarlierWrap = document.getElementById("load-earlier-wrap") as HTMLDivElement;
const loadEarlierBtn = document.getElementById("load-earlier-btn") as HTMLButtonElement;
const transcriptSkeleton = document.getElementById("transcript-skeleton") as HTMLDivElement;
const transcriptEmpty = document.getElementById("transcript-empty") as HTMLDivElement;
const emptyIcon = document.getElementById("empty-icon") as HTMLDivElement;
const emptyNewBtn = document.getElementById("empty-new-btn") as HTMLButtonElement;
const emptyNewIcon = document.getElementById("empty-new-icon") as HTMLSpanElement;
const transcriptList = document.getElementById("transcript-list") as HTMLDivElement;
const jumpBottomBtn = document.getElementById("jump-bottom-btn") as HTMLButtonElement;
const jumpBottomIcon = document.getElementById("jump-bottom-icon") as HTMLSpanElement;

const permissionPickerEl = document.getElementById("permission-picker") as HTMLDivElement;
const modelPickerEl = document.getElementById("model-picker") as HTMLDivElement;
const forkToggleWrap = document.getElementById("fork-toggle-wrap") as HTMLLabelElement;
const forkCheckbox = document.getElementById("fork-checkbox") as HTMLInputElement;
const sendAgyBtn = document.getElementById("send-agy-btn") as HTMLButtonElement;
const sendAgyIcon = document.getElementById("send-agy-icon") as HTMLSpanElement;
const promptInput = document.getElementById("prompt-input") as HTMLTextAreaElement;
const sendBtn = document.getElementById("send-btn") as HTMLButtonElement;
const sendBtnIcon = document.getElementById("send-btn-icon") as HTMLSpanElement;

const newSessionModal = document.getElementById("new-session-modal") as HTMLDivElement;
const newSessionForm = document.getElementById("new-session-form") as HTMLFormElement;
const newCwdInput = document.getElementById("new-cwd-input") as HTMLInputElement;
const recentCwdChips = document.getElementById("recent-cwd-chips") as HTMLDivElement;
const newPermissionPickerEl = document.getElementById("new-permission-picker") as HTMLDivElement;
const newModelPickerEl = document.getElementById("new-model-picker") as HTMLDivElement;
const newPromptInput = document.getElementById("new-prompt-input") as HTMLTextAreaElement;
const modalCloseBtn = document.getElementById("modal-close-btn") as HTMLButtonElement;
const modalCancelBtn = document.getElementById("modal-cancel-btn") as HTMLButtonElement;
const toastEl = document.getElementById("toast") as HTMLDivElement;

// Mount SVG icons
brandIcon.innerHTML = ICON_BRIDGE;
sidebarNewBtn.innerHTML = ICON_PLUS;
sidebarCloseBtn.innerHTML = ICON_CLOSE;
searchIcon.innerHTML = ICON_SEARCH;
sidebarToggleBtn.innerHTML = ICON_SIDEBAR;
refreshBtn.innerHTML = ICON_REFRESH;
newBtnIcon.innerHTML = ICON_PLUS;
stopBtnIcon.innerHTML = ICON_STOP;
cwdIcon.innerHTML = ICON_FOLDER;
errorIcon.innerHTML = ICON_ALERT;
errorDismissBtn.innerHTML = ICON_CLOSE;
emptyIcon.innerHTML = ICON_BRIDGE;
emptyNewIcon.innerHTML = ICON_PLUS;
jumpBottomIcon.innerHTML = ICON_ARROW_DOWN;
sendAgyIcon.innerHTML = ICON_SPARKLES;
sendBtnIcon.innerHTML = ICON_SEND;
modalCloseBtn.innerHTML = ICON_CLOSE;

interface ModeOptionMeta {
  value: PermissionMode;
  label: string;
  shortLabel: string;
  desc: string;
  icon: string;
  tone: "edit" | "plan" | "default" | "danger";
}

const PERMISSION_MODES: ModeOptionMeta[] = [
  {
    value: "acceptEdits",
    label: "Accept Edits",
    shortLabel: "Accept Edits",
    desc: "Auto-approve file edits",
    icon: ICON_MODE_ACCEPT_EDITS,
    tone: "edit",
  },
  {
    value: "plan",
    label: "Plan Mode",
    shortLabel: "Plan",
    desc: "Read-only analysis & planning",
    icon: ICON_MODE_PLAN,
    tone: "plan",
  },
  {
    value: "default",
    label: "Default",
    shortLabel: "Default",
    desc: "Ask before risky actions",
    icon: ICON_MODE_DEFAULT,
    tone: "default",
  },
  {
    value: "bypassPermissions",
    label: "Bypass Permissions",
    shortLabel: "Bypass",
    desc: "Skip all permission checks",
    icon: ICON_MODE_BYPASS,
    tone: "danger",
  },
];

interface PopoverHandle {
  close: () => void;
  isOpen: () => boolean;
}

interface ModePickerHandle extends PopoverHandle {
  getValue: () => PermissionMode;
  setValue: (mode: PermissionMode) => void;
}

interface ModelPickerHandle extends PopoverHandle {
  getValue: () => string;
  setValue: (model: string) => void;
  setModels: (models: ClaudeModelInfo[], source?: "claude_cli" | "fallback") => void;
  setLoading: (loading: boolean) => void;
}

const activePopovers: PopoverHandle[] = [];

function createModePicker(
  rootEl: HTMLElement,
  initial: PermissionMode,
  useShortLabel = true,
  onChange?: (mode: PermissionMode) => void,
): ModePickerHandle {
  const triggerEl = rootEl.querySelector<HTMLButtonElement>(".mode-trigger")!;
  const triggerIconEl = rootEl.querySelector<HTMLSpanElement>(".mode-trigger-icon")!;
  const triggerLabelEl = rootEl.querySelector<HTMLSpanElement>(".mode-trigger-label")!;
  const triggerChevronEl = rootEl.querySelector<HTMLSpanElement>(".mode-trigger-chevron")!;
  const menuEl = rootEl.querySelector<HTMLDivElement>(".mode-menu")!;

  triggerChevronEl.innerHTML = ICON_CHEVRON_DOWN;

  let current: PermissionMode = initial;
  let open = false;
  const optionBtns: HTMLButtonElement[] = [];

  for (const opt of PERMISSION_MODES) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `mode-option${opt.tone === "danger" ? " is-danger" : ""}`;
    btn.setAttribute("role", "option");
    btn.dataset.value = opt.value;

    const iconBadge = document.createElement("span");
    iconBadge.className = `mode-option-icon mode-tone-${opt.tone}`;
    iconBadge.innerHTML = opt.icon;

    const textWrap = document.createElement("span");
    textWrap.className = "mode-option-text";

    const titleEl = document.createElement("span");
    titleEl.className = "mode-option-title";
    titleEl.textContent = opt.label;

    const descEl = document.createElement("span");
    descEl.className = "mode-option-desc";
    descEl.textContent = opt.desc;

    textWrap.appendChild(titleEl);
    textWrap.appendChild(descEl);

    const checkEl = document.createElement("span");
    checkEl.className = "mode-option-check";
    checkEl.innerHTML = ICON_CHECK;

    btn.appendChild(iconBadge);
    btn.appendChild(textWrap);
    btn.appendChild(checkEl);

    btn.addEventListener("click", () => {
      setValue(opt.value);
      onChange?.(opt.value);
      close();
      triggerEl.focus();
    });

    optionBtns.push(btn);
    menuEl.appendChild(btn);
  }

  function syncUI(): void {
    const meta = PERMISSION_MODES.find((m) => m.value === current) ?? PERMISSION_MODES[0];
    rootEl.dataset.mode = meta.value;
    triggerIconEl.innerHTML = meta.icon;
    triggerLabelEl.textContent = useShortLabel ? meta.shortLabel : meta.label;
    triggerEl.title = `${meta.label} — ${meta.desc}`;

    for (const btn of optionBtns) {
      const selected = btn.dataset.value === meta.value;
      btn.classList.toggle("is-selected", selected);
      btn.setAttribute("aria-selected", String(selected));
    }
  }

  function setValue(mode: PermissionMode): void {
    current = mode;
    syncUI();
  }

  function close(): void {
    if (!open) return;
    open = false;
    menuEl.classList.add("hidden");
    triggerEl.setAttribute("aria-expanded", "false");
  }

  function openMenu(): void {
    for (const other of activePopovers) {
      if (other !== handle) other.close();
    }
    open = true;
    menuEl.classList.remove("hidden");
    triggerEl.setAttribute("aria-expanded", "true");
    const activeBtn = optionBtns.find((b) => b.dataset.value === current) ?? optionBtns[0];
    activeBtn?.focus();
  }

  triggerEl.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (open) {
      close();
    } else {
      openMenu();
    }
  });

  triggerEl.addEventListener("keydown", (ev) => {
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      if (!open) openMenu();
    }
  });

  menuEl.addEventListener("keydown", (ev) => {
    const idx = optionBtns.findIndex((b) => b === document.activeElement);
    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      const next = optionBtns[(idx + 1) % optionBtns.length];
      next?.focus();
    } else if (ev.key === "ArrowUp") {
      ev.preventDefault();
      const prev = optionBtns[(idx - 1 + optionBtns.length) % optionBtns.length];
      prev?.focus();
    } else if (ev.key === "Enter" || ev.key === " ") {
      if (idx >= 0) {
        ev.preventDefault();
        optionBtns[idx].click();
      }
    } else if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      close();
      triggerEl.focus();
    }
  });

  document.addEventListener("click", (ev) => {
    if (open && !rootEl.contains(ev.target as Node)) {
      close();
    }
  });

  const handle: ModePickerHandle = {
    getValue: () => current,
    setValue,
    close,
    isOpen: () => open,
  };
  activePopovers.push(handle);
  syncUI();
  return handle;
}

interface ModelVisualMeta {
  dataKey: string;
  shortLabel: string;
  icon: string;
  tone: string;
}

const FALLBACK_MODELS: ClaudeModelInfo[] = [
  {
    value: "default",
    displayName: "Default",
    description: "Use Claude CLI default model",
  },
  {
    value: "opus",
    displayName: "Opus",
    description: "For complex work and everyday tasks",
  },
  {
    value: "sonnet",
    displayName: "Sonnet",
    description: "Most efficient for everyday coding",
  },
  {
    value: "haiku",
    displayName: "Haiku",
    description: "Fastest for quick answers",
  },
  {
    value: "fable",
    displayName: "Fable",
    description: "For your toughest challenges",
  },
];

function normalizeModelValue(raw?: string): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed || trimmed.toLowerCase() === "default") {
    return "";
  }
  return trimmed;
}

function getModelVisualMeta(model: ClaudeModelInfo): ModelVisualMeta {
  const norm = normalizeModelValue(model.value);
  if (!norm) {
    return {
      dataKey: "default",
      shortLabel: "Default",
      icon: ICON_MODEL,
      tone: "model-default",
    };
  }
  const haystack = `${norm} ${model.resolvedModel ?? ""} ${model.displayName}`.toLowerCase();
  if (haystack.includes("opus")) {
    return {
      dataKey: "opus",
      shortLabel: model.displayName,
      icon: ICON_MODEL_OPUS,
      tone: "model-opus",
    };
  }
  if (haystack.includes("sonnet")) {
    return {
      dataKey: "sonnet",
      shortLabel: model.displayName,
      icon: ICON_MODEL_SONNET,
      tone: "model-sonnet",
    };
  }
  if (haystack.includes("haiku")) {
    return {
      dataKey: "haiku",
      shortLabel: model.displayName,
      icon: ICON_MODEL_HAIKU,
      tone: "model-haiku",
    };
  }
  if (haystack.includes("fable")) {
    return {
      dataKey: "fable",
      shortLabel: model.displayName,
      icon: ICON_SPARKLES,
      tone: "model-fable",
    };
  }
  return {
    dataKey: "custom",
    shortLabel: model.displayName,
    icon: ICON_MODEL,
    tone: "model-default",
  };
}

function createModelPicker(
  rootEl: HTMLElement,
  initial = "",
  onChange?: (model: string) => void,
  onRefresh?: () => void,
): ModelPickerHandle {
  const triggerEl = rootEl.querySelector<HTMLButtonElement>(".mode-trigger")!;
  const triggerIconEl = rootEl.querySelector<HTMLSpanElement>(".mode-trigger-icon")!;
  const triggerLabelEl = rootEl.querySelector<HTMLSpanElement>(".mode-trigger-label")!;
  const triggerChevronEl = rootEl.querySelector<HTMLSpanElement>(".mode-trigger-chevron")!;
  const menuEl = rootEl.querySelector<HTMLDivElement>(".mode-menu")!;

  menuEl.classList.add("model-menu");
  menuEl.removeAttribute("role");
  triggerChevronEl.innerHTML = ICON_CHEVRON_DOWN;

  let current = normalizeModelValue(initial);
  let models: ClaudeModelInfo[] = [...FALLBACK_MODELS];
  let modelSource: "claude_cli" | "fallback" = "fallback";
  let loading = false;
  let open = false;
  let optionBtns: HTMLButtonElement[] = [];

  // 1. Header with status hint + refresh button
  const headerEl = document.createElement("div");
  headerEl.className = "model-menu-header";

  const headerTitle = document.createElement("span");
  headerTitle.className = "model-menu-title";
  headerTitle.textContent = "Select a model";

  const headerRight = document.createElement("div");
  headerRight.className = "model-menu-header-right";

  const statusHintEl = document.createElement("span");
  statusHintEl.className = "model-menu-hint hidden";

  const refreshModelsBtn = document.createElement("button");
  refreshModelsBtn.type = "button";
  refreshModelsBtn.className = "model-refresh-btn";
  refreshModelsBtn.title = "Refresh available models from Claude CLI";
  refreshModelsBtn.setAttribute("aria-label", "Refresh available models");
  refreshModelsBtn.innerHTML = ICON_REFRESH;
  refreshModelsBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    onRefresh?.();
  });

  headerRight.appendChild(statusHintEl);
  headerRight.appendChild(refreshModelsBtn);
  headerEl.appendChild(headerTitle);
  headerEl.appendChild(headerRight);
  menuEl.appendChild(headerEl);

  // 2. Scrollable model list
  const listEl = document.createElement("div");
  listEl.className = "model-menu-list";
  listEl.setAttribute("role", "listbox");
  listEl.setAttribute("aria-label", "Available Claude models");
  menuEl.appendChild(listEl);

  // 3. Custom model ID row
  const divider = document.createElement("div");
  divider.className = "mode-menu-divider";
  menuEl.appendChild(divider);

  const customRow = document.createElement("div");
  customRow.className = "mode-custom-row";

  const customInput = document.createElement("input");
  customInput.type = "text";
  customInput.className = "mode-custom-input";
  customInput.placeholder = "Custom model ID…";
  customInput.setAttribute("aria-label", "Custom Claude model ID");

  const customApplyBtn = document.createElement("button");
  customApplyBtn.type = "button";
  customApplyBtn.className = "btn btn-secondary mode-custom-apply";
  customApplyBtn.textContent = "Use";

  const applyCustom = (): void => {
    const normalized = normalizeModelValue(customInput.value);
    setValue(normalized);
    onChange?.(normalized);
    close();
    triggerEl.focus();
  };

  customApplyBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    applyCustom();
  });

  customInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      ev.stopPropagation();
      applyCustom();
    } else if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      close();
      triggerEl.focus();
    }
  });

  customRow.appendChild(customInput);
  customRow.appendChild(customApplyBtn);
  menuEl.appendChild(customRow);

  function findMatchedModel(target: string): ClaudeModelInfo | undefined {
    const norm = normalizeModelValue(target);
    if (!norm) {
      return models.find((m) => normalizeModelValue(m.value) === "");
    }
    const byValue = models.find((m) => normalizeModelValue(m.value) === norm);
    if (byValue) return byValue;
    return models.find(
      (m) =>
        normalizeModelValue(m.value) !== "" &&
        m.resolvedModel?.toLowerCase() === norm.toLowerCase(),
    );
  }

  function syncHeaderStatus(): void {
    refreshModelsBtn.classList.toggle("is-spinning", loading);
    refreshModelsBtn.disabled = loading;
    if (loading) {
      statusHintEl.textContent = "Loading…";
      statusHintEl.classList.remove("hidden");
    } else if (modelSource === "fallback") {
      statusHintEl.textContent = "Fallback";
      statusHintEl.classList.remove("hidden");
    } else {
      statusHintEl.textContent = "";
      statusHintEl.classList.add("hidden");
    }
  }

  function renderOptions(): void {
    listEl.innerHTML = "";
    optionBtns = [];

    for (const opt of models) {
      const optValue = normalizeModelValue(opt.value);
      const visual = getModelVisualMeta(opt);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mode-option";
      btn.setAttribute("role", "option");
      btn.dataset.value = optValue;

      const resolvedNote =
        opt.resolvedModel && opt.resolvedModel !== opt.value ? ` (${opt.resolvedModel})` : "";
      btn.title = `${opt.displayName}${resolvedNote}${opt.description ? ` — ${opt.description}` : ""}`;

      const iconBadge = document.createElement("span");
      iconBadge.className = `mode-option-icon mode-tone-${visual.tone}`;
      iconBadge.innerHTML = visual.icon;

      const textWrap = document.createElement("span");
      textWrap.className = "mode-option-text";

      const titleRow = document.createElement("span");
      titleRow.className = "mode-option-title-row";

      const titleEl = document.createElement("span");
      titleEl.className = "mode-option-title";
      titleEl.textContent = opt.displayName;
      titleRow.appendChild(titleEl);

      if (optValue && optValue.startsWith("claude-")) {
        const idTag = document.createElement("code");
        idTag.className = "mode-option-id";
        idTag.textContent = optValue;
        titleRow.appendChild(idTag);
      }

      textWrap.appendChild(titleRow);

      if (opt.description) {
        const descEl = document.createElement("span");
        descEl.className = "mode-option-desc";
        descEl.textContent = opt.description;
        textWrap.appendChild(descEl);
      }

      const checkEl = document.createElement("span");
      checkEl.className = "mode-option-check";
      checkEl.innerHTML = ICON_CHECK;

      btn.appendChild(iconBadge);
      btn.appendChild(textWrap);
      btn.appendChild(checkEl);

      btn.addEventListener("click", () => {
        setValue(optValue);
        onChange?.(optValue);
        close();
        triggerEl.focus();
      });

      optionBtns.push(btn);
      listEl.appendChild(btn);
    }

    syncUI();
  }

  function syncUI(): void {
    current = normalizeModelValue(current);
    const matched = findMatchedModel(current);
    const matchedValue = matched ? normalizeModelValue(matched.value) : null;

    if (matched) {
      const visual = getModelVisualMeta(matched);
      rootEl.dataset.model = visual.dataKey;
      triggerIconEl.innerHTML = visual.icon;
      triggerLabelEl.textContent = visual.shortLabel;
      const resolvedNote =
        matched.resolvedModel && matched.resolvedModel !== matched.value
          ? ` (${matched.resolvedModel})`
          : "";
      triggerEl.title = `Model: ${matched.displayName}${resolvedNote}${matched.description ? ` — ${matched.description}` : ""}`;
      customInput.value = "";
    } else {
      rootEl.dataset.model = "custom";
      triggerIconEl.innerHTML = ICON_MODEL;
      triggerLabelEl.textContent =
        current.length > 22 ? `${current.slice(0, 20)}…` : current;
      triggerEl.title = `Model: ${current}`;
      customInput.value = current;
    }

    for (const btn of optionBtns) {
      const selected = matchedValue !== null && btn.dataset.value === matchedValue;
      btn.classList.toggle("is-selected", selected);
      btn.setAttribute("aria-selected", String(selected));
    }
  }

  function setValue(model: string): void {
    current = normalizeModelValue(model);
    syncUI();
  }

  function setModels(nextModels: ClaudeModelInfo[], source: "claude_cli" | "fallback" = "claude_cli"): void {
    if (Array.isArray(nextModels) && nextModels.length > 0) {
      models = nextModels;
      modelSource = source;
    }
    loading = false;
    syncHeaderStatus();
    renderOptions();
  }

  function setLoading(nextLoading: boolean): void {
    loading = nextLoading;
    syncHeaderStatus();
  }

  function close(): void {
    if (!open) return;
    open = false;
    menuEl.classList.add("hidden");
    triggerEl.setAttribute("aria-expanded", "false");
  }

  function openMenu(): void {
    for (const other of activePopovers) {
      if (other !== handle) other.close();
    }
    open = true;
    menuEl.classList.remove("hidden");
    triggerEl.setAttribute("aria-expanded", "true");
    const matched = findMatchedModel(current);
    const matchedValue = matched ? normalizeModelValue(matched.value) : null;
    const activeBtn =
      (matchedValue !== null ? optionBtns.find((b) => b.dataset.value === matchedValue) : undefined) ??
      optionBtns[0];
    if (matchedValue !== null && activeBtn) {
      activeBtn.scrollIntoView({ block: "nearest" });
      activeBtn.focus();
    } else {
      customInput.focus();
    }
  }

  triggerEl.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (open) {
      close();
    } else {
      openMenu();
    }
  });

  triggerEl.addEventListener("keydown", (ev) => {
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      if (!open) openMenu();
    }
  });

  menuEl.addEventListener("keydown", (ev) => {
    if (document.activeElement === customInput) return;
    const idx = optionBtns.findIndex((b) => b === document.activeElement);
    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      if (optionBtns.length === 0 || idx === optionBtns.length - 1) {
        customInput.focus();
      } else {
        const next = optionBtns[(idx + 1) % optionBtns.length];
        next?.scrollIntoView({ block: "nearest" });
        next?.focus();
      }
    } else if (ev.key === "ArrowUp") {
      ev.preventDefault();
      if (optionBtns.length > 0) {
        const prev = optionBtns[(idx - 1 + optionBtns.length) % optionBtns.length];
        prev?.scrollIntoView({ block: "nearest" });
        prev?.focus();
      }
    } else if (ev.key === "Enter" || ev.key === " ") {
      if (idx >= 0) {
        ev.preventDefault();
        optionBtns[idx].click();
      }
    } else if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      close();
      triggerEl.focus();
    }
  });

  document.addEventListener("click", (ev) => {
    if (open && !rootEl.contains(ev.target as Node)) {
      close();
    }
  });

  const handle: ModelPickerHandle = {
    getValue: () => current,
    setValue,
    setModels,
    setLoading,
    close,
    isOpen: () => open,
  };
  activePopovers.push(handle);
  syncHeaderStatus();
  renderOptions();
  return handle;
}

const composerModePicker = createModePicker(permissionPickerEl, "acceptEdits", true);
const modalModePicker = createModePicker(newPermissionPickerEl, "acceptEdits", false);
const composerModelPicker = createModelPicker(modelPickerEl, "", undefined, () => {
  void fetchModels(true);
});
const modalModelPicker = createModelPicker(newModelPickerEl, "", undefined, () => {
  void fetchModels(true);
});

// State
const app = new App({ name: "Claude Remote", version: "0.1.0" }, {});
let sessions: SessionSummary[] = [];
let selectedSessionId: string | null = null;
let requestedCwd: string | null = null;
let turns: TranscriptTurn[] = [];
let streamingTurn: TranscriptTurn | null = null;
let hasMoreTranscript = false;
let nextBeforeLine: number | undefined;
let eventCursor = 0;
let selectionSeq = 0;

let searchQuery = "";
let statusFilter: SessionFilter = "all";
const openToolKeys = new Set<string>();
let isLoadingTranscript = false;
let toastTimer: number | null = null;

let inFlightCount = 0;
let isRefreshingSessions = false;
let isFetchingModels = false;
let isPollingEvents = false;
let pollTimer: number | null = null;
let refreshTimer: number | null = null;
let canSendToAntigravity = false;

function showToast(msg: string): void {
  toastEl.textContent = msg;
  toastEl.classList.remove("hidden");
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
  }
  toastTimer = window.setTimeout(() => {
    toastEl.classList.add("hidden");
    toastTimer = null;
  }, 1800);
}

async function copyText(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below for sandboxed iframes
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    ta.style.pointerEvents = "none";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function showError(msg: string): void {
  errorBannerText.textContent = msg;
  errorBanner.classList.remove("hidden");
}

function clearError(): void {
  errorBanner.classList.add("hidden");
  errorBannerText.textContent = "";
}

function getSelectedSession(): SessionSummary | undefined {
  if (!selectedSessionId) return undefined;
  return sessions.find((s) => s.sessionId === selectedSessionId);
}

function applyHostContext(ctx: ReturnType<App["getHostContext"]>): void {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

async function callServerTool<T>(name: string, args: Record<string, unknown>): Promise<T> {
  inFlightCount += 1;
  try {
    const result = await app.callServerTool({ name, arguments: args });
    if (result.isError) {
      const errText =
        (result.content?.[0] as { text?: string } | undefined)?.text ?? `Tool ${name} failed`;
      throw new Error(errText);
    }
    return (result.structuredContent ?? {}) as T;
  } finally {
    inFlightCount = Math.max(0, inFlightCount - 1);
  }
}

function isNearBottom(threshold = 80): boolean {
  const gap = transcriptPane.scrollHeight - transcriptPane.scrollTop - transcriptPane.clientHeight;
  return gap < threshold;
}

function scrollToBottom(smooth = false): void {
  transcriptPane.scrollTo({
    top: transcriptPane.scrollHeight,
    behavior: smooth ? "smooth" : "auto",
  });
  jumpBottomBtn.classList.add("hidden");
}

function updateJumpBottomButton(): void {
  const hasAny = turns.length > 0 || streamingTurn !== null;
  const shouldShow = hasAny && !isLoadingTranscript && !isNearBottom(120);
  jumpBottomBtn.classList.toggle("hidden", !shouldShow);
}

function isNarrowViewport(): boolean {
  return window.innerWidth < 740;
}

function setDrawerOpen(open: boolean): void {
  consoleShell.classList.toggle("drawer-open", open);
  sidebarBackdrop.classList.toggle("hidden", !open);
}

function toggleSidebar(): void {
  if (isNarrowViewport()) {
    const isOpen = consoleShell.classList.contains("drawer-open");
    setDrawerOpen(!isOpen);
  } else {
    consoleShell.classList.toggle("sidebar-collapsed");
  }
}

function formatRelativeTime(ms: number): string {
  if (!ms || Number.isNaN(ms)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d`;
}

function shortenPath(fullPath: string): string {
  if (!fullPath) return "—";
  const parts = fullPath.split("/").filter(Boolean);
  if (parts.length <= 2) return fullPath;
  return `…/${parts.slice(-2).join("/")}`;
}

function getWorkspaceLabel(cwd: string): string {
  if (!cwd) return "(unknown workspace)";
  const parts = cwd.split("/").filter(Boolean);
  return parts[parts.length - 1] || cwd;
}

const STATUS_LABELS: Record<SessionStatus, string> = {
  running: "Running",
  waiting: "Waiting",
  idle: "Idle",
  stopped: "Stopped",
  error: "Error",
};

function statusPriority(status: SessionStatus): number {
  if (status === "running") return 4;
  if (status === "waiting") return 3;
  if (status === "idle") return 2;
  if (status === "error") return 1;
  return 0;
}

function matchesSessionFilter(s: SessionSummary): boolean {
  if (
    statusFilter === "active" &&
    s.status !== "running" &&
    s.status !== "waiting" &&
    s.status !== "idle"
  ) {
    return false;
  }
  if (statusFilter === "waiting" && s.status !== "waiting") {
    return false;
  }
  if (searchQuery) {
    const q = searchQuery.toLowerCase();
    const haystack = `${s.name} ${s.cwd} ${s.sessionId} ${s.waitingFor ?? ""}`.toLowerCase();
    if (!haystack.includes(q)) return false;
  }
  return true;
}

function renderSessionList(): void {
  sessionCount.textContent = String(sessions.length);

  if (selectedSessionId && !sessions.some((s) => s.sessionId === selectedSessionId)) {
    selectedSessionId = sessions[0]?.sessionId ?? null;
  } else if (!selectedSessionId && sessions.length > 0) {
    selectedSessionId = sessions[0].sessionId;
  }

  const filtered = sessions.filter(matchesSessionFilter);
  sessionListEl.innerHTML = "";

  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.className = "session-list-empty";
    empty.textContent =
      sessions.length === 0
        ? "No Claude Code sessions found."
        : "No sessions match the current filter.";
    sessionListEl.appendChild(empty);
    updateTopBarMeta();
    return;
  }

  const grouped = new Map<string, SessionSummary[]>();
  for (const s of filtered) {
    const key = s.cwd || "";
    const arr = grouped.get(key) ?? [];
    arr.push(s);
    grouped.set(key, arr);
  }

  const sortedGroups = [...grouped.entries()].sort((a, b) => {
    const aMaxPri = Math.max(...a[1].map((s) => statusPriority(s.status)));
    const bMaxPri = Math.max(...b[1].map((s) => statusPriority(s.status)));
    if (aMaxPri !== bMaxPri) return bMaxPri - aMaxPri;
    const aLatest = Math.max(...a[1].map((s) => s.startedAt || 0));
    const bLatest = Math.max(...b[1].map((s) => s.startedAt || 0));
    return bLatest - aLatest;
  });

  for (const [cwd, groupSessions] of sortedGroups) {
    const groupEl = document.createElement("div");
    groupEl.className = "session-group";

    const headerEl = document.createElement("div");
    headerEl.className = "session-group-header";
    headerEl.title = cwd || "(unknown workspace)";

    const nameEl = document.createElement("span");
    nameEl.className = "session-group-name";
    nameEl.textContent = getWorkspaceLabel(cwd);
    headerEl.appendChild(nameEl);

    const countEl = document.createElement("span");
    countEl.textContent = String(groupSessions.length);
    headerEl.appendChild(countEl);
    groupEl.appendChild(headerEl);

    const sortedItems = [...groupSessions].sort((a, b) => {
      const pDiff = statusPriority(b.status) - statusPriority(a.status);
      if (pDiff !== 0) return pDiff;
      return (b.startedAt || 0) - (a.startedAt || 0);
    });

    for (const s of sortedItems) {
      const item = document.createElement("button");
      item.type = "button";
      item.className = `session-item status-${s.status}${
        s.sessionId === selectedSessionId ? " is-selected" : ""
      }`;
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", String(s.sessionId === selectedSessionId));
      item.title = `${s.name}\n${s.cwd || "unknown cwd"}\n${s.sessionId}`;

      const topRow = document.createElement("div");
      topRow.className = "session-item-top";

      const titleWrap = document.createElement("div");
      titleWrap.className = "session-item-title-wrap";

      const dot = document.createElement("span");
      dot.className = "status-dot";
      titleWrap.appendChild(dot);

      const titleSpan = document.createElement("span");
      titleSpan.className = "session-item-name";
      titleSpan.textContent = s.name;
      titleWrap.appendChild(titleSpan);
      topRow.appendChild(titleWrap);

      const timeSpan = document.createElement("span");
      timeSpan.className = "session-item-time";
      timeSpan.textContent = formatRelativeTime(s.startedAt);
      topRow.appendChild(timeSpan);
      item.appendChild(topRow);

      const subRow = document.createElement("div");
      subRow.className = "session-item-sub";
      const subLeft = document.createElement("span");
      subLeft.className = "session-item-sub-left";
      const statusPill = document.createElement("span");
      statusPill.className = `session-item-status session-status-${s.status}`;
      statusPill.textContent = STATUS_LABELS[s.status];
      const kindSpan = document.createElement("span");
      kindSpan.textContent = s.kind;
      subLeft.appendChild(statusPill);
      subLeft.appendChild(kindSpan);

      const idSpan = document.createElement("span");
      idSpan.textContent = s.sessionId.slice(0, 8);
      subRow.appendChild(subLeft);
      subRow.appendChild(idSpan);
      item.appendChild(subRow);

      if (s.waitingFor) {
        const waitRow = document.createElement("div");
        waitRow.className = "session-item-wait";
        waitRow.textContent = `Waiting: ${s.waitingFor}`;
        item.appendChild(waitRow);
      }

      item.addEventListener("click", () => {
        if (s.sessionId !== selectedSessionId) {
          selectedSessionId = s.sessionId;
          if (s.model) {
            composerModelPicker.setValue(s.model);
          }
          renderSessionList();
          void loadSessionTranscript(s.sessionId);
        }
        if (isNarrowViewport()) {
          setDrawerOpen(false);
        }
      });

      groupEl.appendChild(item);
    }

    sessionListEl.appendChild(groupEl);
  }

  updateTopBarMeta();
}

function updateTopBarMeta(): void {
  const sess = getSelectedSession();
  const status: SessionStatus = sess?.status ?? "idle";

  activeSessionName.textContent = sess?.name ?? "No session selected";

  statusBadge.className = `status-badge status-${status}`;
  statusText.textContent = STATUS_LABELS[status];
  statusBadge.title = sess?.waitingFor
    ? `Waiting: ${sess.waitingFor}`
    : `Status: ${STATUS_LABELS[status]}`;

  const fullCwd = sess?.cwd || requestedCwd || "";
  cwdDisplay.textContent = shortenPath(fullCwd);
  cwdBtn.title = fullCwd ? `Copy path: ${fullCwd}` : "No working directory";
  cwdBtn.disabled = !fullCwd;

  if (sess) {
    sessionIdBtn.classList.remove("hidden");
    sessionIdDisplay.textContent = sess.sessionId.slice(0, 8);
    sessionIdBtn.title = `Copy session ID: ${sess.sessionId}`;

    sessionKindPill.classList.remove("hidden");
    sessionKindPill.textContent = sess.kind;
  } else {
    sessionIdBtn.classList.add("hidden");
    sessionKindPill.classList.add("hidden");
  }

  if (sess?.waitingFor) {
    waitingPill.classList.remove("hidden");
    waitingPill.textContent = sess.waitingFor;
    waitingPill.title = sess.waitingFor;
  } else {
    waitingPill.classList.add("hidden");
  }

  stopBtn.disabled = !sess || (sess.status !== "running" && sess.status !== "waiting");

  if (sess && sess.kind === "interactive") {
    forkToggleWrap.classList.remove("hidden");
  } else {
    forkToggleWrap.classList.add("hidden");
    forkCheckbox.checked = false;
  }

  updateSendToAntigravityButton();
}

function getLatestAssistantText(): string {
  if (streamingTurn?.text.trim()) {
    return streamingTurn.text.trim();
  }
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i].role === "assistant" && turns[i].text.trim()) {
      return turns[i].text.trim();
    }
  }
  return "";
}

function updateSendToAntigravityButton(): void {
  if (!canSendToAntigravity) {
    sendAgyBtn.classList.add("hidden");
    return;
  }
  sendAgyBtn.classList.remove("hidden");
  sendAgyBtn.disabled = !getLatestAssistantText();
}

function getToolCategoryClass(toolName: string): string {
  const lower = toolName.toLowerCase();
  if (/(read|glob|grep|ls|find|search|view|list|fetch)/.test(lower)) {
    return "tool-cat-read";
  }
  if (/(edit|write|patch|create|delete|notebook)/.test(lower)) {
    return "tool-cat-edit";
  }
  if (/(bash|exec|run|shell|terminal|command|task|agent)/.test(lower)) {
    return "tool-cat-exec";
  }
  return "tool-cat-other";
}

function buildToolKey(turnId: string, tc: TranscriptToolCall, idx: number): string {
  return `${turnId}::${tc.id ?? `${tc.name}-${idx}`}`;
}

function createTurnElement(turn: TranscriptTurn, isStreaming: boolean): HTMLElement {
  const card = document.createElement("article");
  card.className = `turn-card turn-${turn.role}${isStreaming ? " turn-streaming" : ""}`;
  card.dataset.turnId = turn.id;

  const header = document.createElement("div");
  header.className = "turn-header";

  const authorWrap = document.createElement("div");
  authorWrap.className = "turn-author";

  const avatar = document.createElement("span");
  avatar.className = `role-avatar role-avatar-${turn.role}`;
  avatar.textContent = turn.role === "user" ? "You" : "Claude";
  authorWrap.appendChild(avatar);

  if (isStreaming) {
    const streamBadge = document.createElement("span");
    streamBadge.className = "streaming-pill";
    streamBadge.textContent = "streaming…";
    authorWrap.appendChild(streamBadge);
  }
  header.appendChild(authorWrap);

  const headerRight = document.createElement("div");
  headerRight.className = "turn-header-right";

  if (turn.text.trim()) {
    const actions = document.createElement("div");
    actions.className = "turn-actions";

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "turn-action-btn turn-copy-btn";
    copyBtn.title = "Copy message";
    copyBtn.innerHTML = ICON_COPY;
    actions.appendChild(copyBtn);

    if (canSendToAntigravity) {
      const agyBtn = document.createElement("button");
      agyBtn.type = "button";
      agyBtn.className = "turn-action-btn turn-send-agy-btn";
      agyBtn.title = "Send this message to Antigravity";
      agyBtn.innerHTML = ICON_SPARKLES;
      actions.appendChild(agyBtn);
    }

    headerRight.appendChild(actions);
  }

  if (turn.timestamp) {
    const timeSpan = document.createElement("span");
    timeSpan.className = "turn-time";
    const date = new Date(turn.timestamp);
    timeSpan.textContent = Number.isNaN(date.getTime())
      ? turn.timestamp
      : date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    headerRight.appendChild(timeSpan);
  }

  header.appendChild(headerRight);
  card.appendChild(header);

  if (turn.text) {
    const body = document.createElement("div");
    body.className = "turn-body";
    body.innerHTML = renderMarkdownSafe(turn.text);
    card.appendChild(body);
  }

  if (turn.toolCalls.length > 0) {
    const toolsWrap = document.createElement("div");
    toolsWrap.className = "tool-cards";
    turn.toolCalls.forEach((tc, idx) => {
      const key = buildToolKey(turn.id, tc, idx);
      const details = document.createElement("details");
      details.className = "tool-card";
      if (openToolKeys.has(key)) {
        details.open = true;
      }
      details.addEventListener("toggle", () => {
        if (details.open) {
          openToolKeys.add(key);
        } else {
          openToolKeys.delete(key);
        }
      });

      const summary = document.createElement("summary");

      const chevron = document.createElement("span");
      chevron.className = "tool-chevron";
      chevron.innerHTML = ICON_CHEVRON;
      summary.appendChild(chevron);

      const nameEl = document.createElement("span");
      nameEl.className = `tool-name ${getToolCategoryClass(tc.name)}`;
      nameEl.textContent = tc.name;
      summary.appendChild(nameEl);

      if (tc.inputSummary) {
        const previewEl = document.createElement("span");
        previewEl.className = "tool-preview";
        previewEl.textContent = tc.inputSummary.slice(0, 120);
        summary.appendChild(previewEl);
      }

      if (tc.isError) {
        const errPill = document.createElement("span");
        errPill.className = "tool-error-pill";
        errPill.textContent = "error";
        summary.appendChild(errPill);
      } else if (tc.output !== undefined) {
        const okEl = document.createElement("span");
        okEl.className = "tool-status-ok";
        okEl.title = "Completed";
        okEl.innerHTML = ICON_CHECK;
        summary.appendChild(okEl);
      }

      details.appendChild(summary);

      const body = document.createElement("div");
      body.className = "tool-card-body";
      if (tc.inputSummary) {
        const lbl = document.createElement("div");
        lbl.className = "tool-section-label";
        lbl.textContent = "Input";
        body.appendChild(lbl);
        body.appendChild(document.createTextNode(tc.inputSummary));
      }
      if (tc.output !== undefined) {
        const lbl = document.createElement("div");
        lbl.className = "tool-section-label";
        lbl.textContent = tc.isError ? "Error Output" : "Output";
        body.appendChild(lbl);
        body.appendChild(document.createTextNode(tc.output));
      }
      details.appendChild(body);
      toolsWrap.appendChild(details);
    });
    card.appendChild(toolsWrap);
  }

  return card;
}

function renderTranscript(autoScroll: boolean): void {
  const shouldStick = autoScroll && isNearBottom();

  loadEarlierWrap.classList.toggle("hidden", !hasMoreTranscript || isLoadingTranscript);
  transcriptSkeleton.classList.toggle("hidden", !isLoadingTranscript);

  const hasAny = turns.length > 0 || streamingTurn !== null;
  transcriptEmpty.classList.toggle("hidden", hasAny || isLoadingTranscript);

  transcriptList.innerHTML = "";
  for (const turn of turns) {
    transcriptList.appendChild(createTurnElement(turn, false));
  }
  if (streamingTurn) {
    transcriptList.appendChild(createTurnElement(streamingTurn, true));
  }

  updateSendToAntigravityButton();

  if (shouldStick) {
    scrollToBottom();
  } else {
    updateJumpBottomButton();
  }
}

function updateStreamingCardInPlace(autoScroll: boolean): void {
  if (!streamingTurn) return;
  const shouldStick = autoScroll && isNearBottom();
  transcriptEmpty.classList.add("hidden");

  const nextEl = createTurnElement(streamingTurn, true);
  const existing = transcriptList.querySelector(".turn-streaming");
  if (existing) {
    existing.replaceWith(nextEl);
  } else {
    transcriptList.appendChild(nextEl);
  }

  updateSendToAntigravityButton();

  if (shouldStick) {
    scrollToBottom();
  } else {
    updateJumpBottomButton();
  }
}

function stopPolling(): void {
  if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}

function startPolling(): void {
  if (pollTimer !== null || !selectedSessionId) return;
  pollTimer = window.setInterval(() => {
    void pollOnce();
  }, 400);
}

function ensureStreamingTurn(): TranscriptTurn {
  if (!streamingTurn) {
    streamingTurn = {
      id: `stream-${Date.now()}`,
      lineNumber: Number.MAX_SAFE_INTEGER,
      role: "assistant",
      timestamp: new Date().toISOString(),
      text: "",
      toolCalls: [],
      isTruncated: false,
    };
  }
  return streamingTurn;
}

function applyPolledEvents(events: BufferedEvent[]): void {
  if (events.length === 0) return;

  let committedChanged = false;

  for (const ev of events) {
    if (ev.type === "user_prompt" && ev.textDelta) {
      const last = turns[turns.length - 1];
      if (!last || last.role !== "user" || last.text !== ev.textDelta) {
        turns.push({
          id: `prompt-${ev.cursor}`,
          lineNumber: Number.MAX_SAFE_INTEGER,
          role: "user",
          timestamp: new Date(ev.timestamp).toISOString(),
          text: ev.textDelta,
          toolCalls: [],
          isTruncated: false,
        });
        committedChanged = true;
      }
      ensureStreamingTurn();
    } else if (ev.type === "stream_delta" && ev.textDelta) {
      const st = ensureStreamingTurn();
      st.text += ev.textDelta;
    } else if (ev.type === "assistant_message" && ev.textDelta) {
      const st = ensureStreamingTurn();
      if (!st.text) {
        st.text = ev.textDelta;
      }
    } else if ((ev.type === "tool_use_start" || ev.type === "tool_use") && ev.toolUse) {
      const st = ensureStreamingTurn();
      const existing = ev.toolUse.id
        ? st.toolCalls.find((t) => t.id === ev.toolUse!.id)
        : undefined;
      if (existing) {
        existing.name = ev.toolUse.name;
        if (ev.toolUse.inputSummary) {
          existing.inputSummary = ev.toolUse.inputSummary;
        }
      } else {
        st.toolCalls.push({
          id: ev.toolUse.id,
          name: ev.toolUse.name,
          inputSummary: ev.toolUse.inputSummary,
        });
      }
    } else if (ev.type === "tool_result" && ev.toolResult) {
      const st = ensureStreamingTurn();
      const target = ev.toolResult.toolUseId
        ? st.toolCalls.find((t) => t.id === ev.toolResult!.toolUseId)
        : undefined;
      if (target) {
        target.output = ev.toolResult.output;
        target.isError = ev.toolResult.isError;
        target.isTruncated = ev.toolResult.isTruncated;
      } else {
        st.toolCalls.push({
          id: ev.toolResult.toolUseId,
          name: "ToolResult",
          output: ev.toolResult.output,
          isError: ev.toolResult.isError,
          isTruncated: ev.toolResult.isTruncated,
        });
      }
    } else if (ev.type === "result" && ev.result) {
      const st = ensureStreamingTurn();
      if (!st.text && ev.result.resultText) {
        st.text = ev.result.resultText;
      }
      turns.push({ ...st });
      streamingTurn = null;
      committedChanged = true;
    }
  }

  if (committedChanged || !streamingTurn) {
    renderTranscript(true);
  } else {
    updateStreamingCardInPlace(true);
  }
}

async function pollOnce(): Promise<void> {
  if (!selectedSessionId || isPollingEvents || inFlightCount >= 3) {
    return;
  }
  const targetSession = selectedSessionId;
  const seq = selectionSeq;
  isPollingEvents = true;
  try {
    const res = await callServerTool<PollEventsResult>("claude_poll_events", {
      sessionId: targetSession,
      cursor: eventCursor,
    });
    if (seq !== selectionSeq) return;

    if (res.sessionId && res.sessionId !== selectedSessionId) {
      const existing = sessions.find((s) => s.sessionId === selectedSessionId);
      if (existing) {
        existing.sessionId = res.sessionId;
      }
      selectedSessionId = res.sessionId;
      renderSessionList();
    }

    if (res.managed === false) {
      stopPolling();
      return;
    }

    eventCursor = Math.max(eventCursor, res.nextCursor ?? eventCursor);
    applyPolledEvents(res.events ?? []);

    const sess = getSelectedSession();
    if (sess) {
      const statusChanged = sess.status !== res.status || sess.waitingFor !== res.waitingFor;
      sess.status = res.status;
      sess.waitingFor = res.waitingFor;
      if (statusChanged) {
        renderSessionList();
      } else {
        updateTopBarMeta();
      }
    }

    if (res.status !== "running") {
      if (streamingTurn) {
        turns.push({ ...streamingTurn });
        streamingTurn = null;
        renderTranscript(true);
      }
      stopPolling();
    }
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err));
    stopPolling();
  } finally {
    isPollingEvents = false;
  }
}

async function loadSessionTranscript(sessionId: string): Promise<void> {
  const seq = ++selectionSeq;
  stopPolling();
  turns = [];
  streamingTurn = null;
  hasMoreTranscript = false;
  nextBeforeLine = undefined;
  eventCursor = 0;
  openToolKeys.clear();
  isLoadingTranscript = true;
  renderTranscript(false);

  const sess = sessions.find((s) => s.sessionId === sessionId);
  try {
    const resp = await callServerTool<TranscriptResponse>("claude_get_transcript", {
      sessionId,
      cwd: sess?.cwd || undefined,
      limit: 50,
    });
    if (seq !== selectionSeq) return;

    isLoadingTranscript = false;
    turns = resp.turns ?? [];
    hasMoreTranscript = Boolean(resp.hasMore);
    nextBeforeLine = resp.nextBeforeLine;
    renderTranscript(false);
    scrollToBottom();

    if (sess?.kind === "managed") {
      const pollRes = await callServerTool<PollEventsResult>("claude_poll_events", {
        sessionId,
        cursor: 0,
      });
      if (seq !== selectionSeq) return;
      if (pollRes.managed !== false) {
        eventCursor = pollRes.nextCursor ?? 0;
        if (pollRes.events?.length) {
          applyPolledEvents(pollRes.events);
          scrollToBottom();
        }
        if (pollRes.status === "running") {
          startPolling();
        }
      }
    }
  } catch (err) {
    if (seq === selectionSeq) {
      isLoadingTranscript = false;
      renderTranscript(false);
      showError(err instanceof Error ? err.message : String(err));
    }
  }
}

async function loadEarlierMessages(): Promise<void> {
  if (!selectedSessionId || !hasMoreTranscript || !nextBeforeLine) return;
  const targetSession = selectedSessionId;
  const seq = selectionSeq;
  const sess = getSelectedSession();
  const prevHeight = transcriptPane.scrollHeight;
  const prevTop = transcriptPane.scrollTop;

  loadEarlierBtn.disabled = true;
  try {
    const resp = await callServerTool<TranscriptResponse>("claude_get_transcript", {
      sessionId: targetSession,
      cwd: sess?.cwd || undefined,
      limit: 50,
      beforeLine: nextBeforeLine,
    });
    if (seq !== selectionSeq) return;

    const existingIds = new Set(turns.map((t) => t.id));
    const older = (resp.turns ?? []).filter((t) => !existingIds.has(t.id));
    turns = [...older, ...turns];
    hasMoreTranscript = Boolean(resp.hasMore);
    nextBeforeLine = resp.nextBeforeLine;
    renderTranscript(false);

    const delta = transcriptPane.scrollHeight - prevHeight;
    transcriptPane.scrollTop = prevTop + Math.max(0, delta);
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err));
  } finally {
    loadEarlierBtn.disabled = false;
  }
}

async function refreshSessions(preserveSelection = true, manual = false): Promise<void> {
  if (isRefreshingSessions || inFlightCount >= 3) return;
  isRefreshingSessions = true;
  if (manual) {
    refreshBtn.classList.add("is-spinning");
  }
  try {
    const res = await callServerTool<{ sessions: SessionSummary[] }>("claude_list_sessions", {
      includeCompleted: true,
    });
    const nextSessions = res.sessions ?? [];
    const prevId = preserveSelection ? selectedSessionId : null;
    sessions = nextSessions;

    if (prevId && sessions.some((s) => s.sessionId === prevId)) {
      selectedSessionId = prevId;
    } else if (!selectedSessionId && sessions.length > 0) {
      selectedSessionId = sessions[0].sessionId;
    }

    renderSessionList();

    const active = getSelectedSession();
    if (active?.kind === "managed" && active.status === "running") {
      startPolling();
    } else {
      stopPolling();
    }
  } catch (err) {
    if (manual) {
      showError(err instanceof Error ? err.message : String(err));
    }
  } finally {
    isRefreshingSessions = false;
    refreshBtn.classList.remove("is-spinning");
  }
}

function autoResizePromptInput(): void {
  promptInput.style.height = "auto";
  promptInput.style.height = `${Math.min(promptInput.scrollHeight, 160)}px`;
}

async function handleSendPrompt(): Promise<void> {
  const prompt = promptInput.value.trim();
  if (!prompt) return;

  const sess = getSelectedSession();
  const permissionMode = composerModePicker.getValue();
  const selectedModel = composerModelPicker.getValue() || undefined;
  const forkSession = Boolean(sess?.kind === "interactive" && forkCheckbox.checked);

  if (!sess && !requestedCwd) {
    openNewSessionModal(prompt);
    return;
  }

  clearError();
  promptInput.value = "";
  autoResizePromptInput();
  sendBtn.disabled = true;

  try {
    const res = await callServerTool<{
      sessionId: string;
      status: SessionStatus;
      cursor: number;
      model?: string;
    }>("claude_send_prompt", {
      prompt,
      sessionId: sess?.sessionId,
      cwd: sess?.cwd || requestedCwd || undefined,
      forkSession,
      permissionMode,
      model: selectedModel,
      waitForCompletion: false,
    });

    const newId = res.sessionId;
    if (!sess || newId !== sess.sessionId) {
      selectedSessionId = newId;
      turns = forkSession ? [...turns] : [];
      streamingTurn = null;
      eventCursor = 0;
      sessions.unshift({
        sessionId: newId,
        name: sess ? `${sess.name} (fork)` : newId.slice(0, 8),
        cwd: sess?.cwd || requestedCwd || "",
        status: "running",
        kind: "managed",
        model: res.model ?? selectedModel,
        startedAt: Date.now(),
        transcriptExists: false,
      });
      renderSessionList();
    } else {
      sess.status = "running";
      sess.kind = "managed";
      sess.waitingFor = undefined;
      sess.model = res.model ?? selectedModel;
      renderSessionList();
    }

    turns.push({
      id: `local-user-${Date.now()}`,
      lineNumber: Number.MAX_SAFE_INTEGER,
      role: "user",
      timestamp: new Date().toISOString(),
      text: prompt,
      toolCalls: [],
      isTruncated: false,
    });
    ensureStreamingTurn();
    renderTranscript(true);
    scrollToBottom();
    startPolling();
  } catch (err) {
    promptInput.value = prompt;
    autoResizePromptInput();
    showError(err instanceof Error ? err.message : String(err));
  } finally {
    sendBtn.disabled = false;
  }
}

async function handleStopSession(): Promise<void> {
  if (!selectedSessionId) return;
  clearError();
  stopBtn.disabled = true;
  try {
    const res = await callServerTool<StopSessionResult>("claude_stop_session", {
      sessionId: selectedSessionId,
    });
    if (res.stopped) {
      const sess = getSelectedSession();
      if (sess) {
        sess.status = res.status;
        sess.waitingFor = undefined;
      }
      if (streamingTurn) {
        turns.push({ ...streamingTurn });
        streamingTurn = null;
      }
      stopPolling();
      renderSessionList();
      renderTranscript(false);
      showToast("Session stopped");
    } else {
      updateTopBarMeta();
      showToast(res.message || "Could not stop external session");
      void refreshSessions(true, false);
    }
  } catch (err) {
    updateTopBarMeta();
    showError(err instanceof Error ? err.message : String(err));
  }
}

function renderRecentCwdChips(): void {
  const unique = new Set<string>();
  if (requestedCwd) unique.add(requestedCwd);
  for (const s of sessions) {
    if (s.cwd) unique.add(s.cwd);
  }
  const list = [...unique].slice(0, 6);
  recentCwdChips.innerHTML = "";

  if (list.length === 0) {
    recentCwdChips.classList.add("hidden");
    return;
  }

  recentCwdChips.classList.remove("hidden");
  for (const dir of list) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "cwd-chip";
    chip.textContent = getWorkspaceLabel(dir);
    chip.title = dir;
    chip.addEventListener("click", () => {
      newCwdInput.value = dir;
      newPromptInput.focus();
    });
    recentCwdChips.appendChild(chip);
  }
}

function openNewSessionModal(prefillPrompt = ""): void {
  composerModePicker.close();
  composerModelPicker.close();
  const sess = getSelectedSession();
  newCwdInput.value = sess?.cwd || requestedCwd || "";
  modalModePicker.setValue(composerModePicker.getValue());
  modalModelPicker.setValue(composerModelPicker.getValue());
  newPromptInput.value = prefillPrompt;
  renderRecentCwdChips();
  newSessionModal.classList.remove("hidden");
  if (!newCwdInput.value) {
    newCwdInput.focus();
  } else {
    newPromptInput.focus();
  }
}

function closeNewSessionModal(): void {
  modalModePicker.close();
  modalModelPicker.close();
  newSessionModal.classList.add("hidden");
}

async function handleNewSessionSubmit(ev: Event): Promise<void> {
  ev.preventDefault();
  const cwd = newCwdInput.value.trim();
  const prompt = newPromptInput.value.trim();
  const permissionMode = modalModePicker.getValue();
  const selectedModel = modalModelPicker.getValue() || undefined;
  if (!cwd || !prompt) return;

  clearError();
  closeNewSessionModal();
  if (isNarrowViewport()) {
    setDrawerOpen(false);
  }

  try {
    const res = await callServerTool<{
      sessionId: string;
      status: SessionStatus;
      cursor: number;
      model?: string;
    }>("claude_send_prompt", {
      prompt,
      cwd,
      permissionMode,
      model: selectedModel,
      waitForCompletion: false,
    });

    composerModePicker.setValue(permissionMode);
    composerModelPicker.setValue(selectedModel ?? "");

    const folderName = cwd.split("/").filter(Boolean).pop() || res.sessionId.slice(0, 8);
    sessions.unshift({
      sessionId: res.sessionId,
      name: folderName,
      cwd,
      status: "running",
      kind: "managed",
      model: res.model ?? selectedModel,
      startedAt: Date.now(),
      transcriptExists: false,
    });

    selectedSessionId = res.sessionId;
    turns = [
      {
        id: `local-user-${Date.now()}`,
        lineNumber: Number.MAX_SAFE_INTEGER,
        role: "user",
        timestamp: new Date().toISOString(),
        text: prompt,
        toolCalls: [],
        isTruncated: false,
      },
    ];
    streamingTurn = null;
    ensureStreamingTurn();
    eventCursor = 0;

    renderSessionList();
    renderTranscript(true);
    scrollToBottom();
    startPolling();
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err));
  }
}

async function sendTextToAntigravity(rawText: string): Promise<void> {
  if (!rawText.trim() || !canSendToAntigravity) return;
  const sess = getSelectedSession();
  const label = sess ? `${sess.name} (${sess.sessionId.slice(0, 8)})` : "Claude session";
  const snippet =
    rawText.length > 4000 ? rawText.slice(0, 4000) + "\n... [truncated]" : rawText;

  try {
    const result = await app.sendMessage({
      role: "user",
      content: [
        {
          type: "text",
          text: `From Claude Remote (${label}):\n\n${snippet}`,
        },
      ],
    });
    if (result.isError) {
      showError("Antigravity declined the message.");
    } else {
      showToast("Sent to Antigravity");
    }
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err));
  }
}

async function fetchModels(forceRefresh = false): Promise<void> {
  if (isFetchingModels) return;
  isFetchingModels = true;
  composerModelPicker.setLoading(true);
  modalModelPicker.setLoading(true);
  try {
    const res = await callServerTool<ListModelsResult>("claude_list_models", { forceRefresh });
    if (Array.isArray(res.models) && res.models.length > 0) {
      composerModelPicker.setModels(res.models, res.source);
      modalModelPicker.setModels(res.models, res.source);
    } else {
      composerModelPicker.setLoading(false);
      modalModelPicker.setLoading(false);
    }
  } catch {
    composerModelPicker.setLoading(false);
    modalModelPicker.setLoading(false);
  } finally {
    isFetchingModels = false;
  }
}

function hydrateFromOpenConsoleResult(payload: OpenConsolePayload): void {
  if (payload.requestedCwd) {
    requestedCwd = payload.requestedCwd;
  }
  if (Array.isArray(payload.models) && payload.models.length > 0) {
    composerModelPicker.setModels(payload.models, "claude_cli");
    modalModelPicker.setModels(payload.models, "claude_cli");
  }
  if (Array.isArray(payload.sessions)) {
    sessions = payload.sessions;
  }
  const targetId = payload.selectedSessionId ?? sessions[0]?.sessionId ?? null;
  if (targetId) {
    selectedSessionId = targetId;
  }
  renderSessionList();

  if (selectedSessionId) {
    void loadSessionTranscript(selectedSessionId);
  }
}

// Wire DOM events
sidebarToggleBtn.addEventListener("click", toggleSidebar);
sidebarCloseBtn.addEventListener("click", () => setDrawerOpen(false));
sidebarBackdrop.addEventListener("click", () => setDrawerOpen(false));

sessionSearch.addEventListener("input", () => {
  searchQuery = sessionSearch.value.trim();
  renderSessionList();
});

sessionFilterBar.addEventListener("click", (ev) => {
  const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>(".filter-chip");
  if (!btn) return;
  const next = btn.dataset.filter as SessionFilter | undefined;
  if (!next || next === statusFilter) return;
  statusFilter = next;
  for (const chip of sessionFilterBar.querySelectorAll<HTMLButtonElement>(".filter-chip")) {
    const active = chip.dataset.filter === statusFilter;
    chip.classList.toggle("is-active", active);
    chip.setAttribute("aria-selected", String(active));
  }
  renderSessionList();
});

refreshBtn.addEventListener("click", () => {
  void refreshSessions(true, true);
  void fetchModels(true);
});

sidebarNewBtn.addEventListener("click", () => {
  openNewSessionModal();
});

newSessionBtn.addEventListener("click", () => {
  openNewSessionModal();
});

emptyNewBtn.addEventListener("click", () => {
  openNewSessionModal();
});

stopBtn.addEventListener("click", () => {
  void handleStopSession();
});

cwdBtn.addEventListener("click", async () => {
  const sess = getSelectedSession();
  const fullCwd = sess?.cwd || requestedCwd || "";
  if (await copyText(fullCwd)) {
    showToast("Copied path");
  }
});

sessionIdBtn.addEventListener("click", async () => {
  const sess = getSelectedSession();
  if (sess && (await copyText(sess.sessionId))) {
    showToast("Copied session ID");
  }
});

loadEarlierBtn.addEventListener("click", () => {
  void loadEarlierMessages();
});

transcriptPane.addEventListener("scroll", () => {
  updateJumpBottomButton();
});

jumpBottomBtn.addEventListener("click", () => {
  scrollToBottom(true);
});

transcriptList.addEventListener("click", async (ev) => {
  const target = ev.target as HTMLElement | null;
  if (!target) return;

  const codeCopyBtn = target.closest<HTMLButtonElement>(".code-copy-btn");
  if (codeCopyBtn) {
    const codeEl = codeCopyBtn.closest(".code-block")?.querySelector("pre > code");
    const rawCode = codeEl?.textContent ?? "";
    if (await copyText(rawCode)) {
      const prev = codeCopyBtn.textContent;
      codeCopyBtn.textContent = "Copied";
      showToast("Copied code");
      window.setTimeout(() => {
        codeCopyBtn.textContent = prev ?? "Copy";
      }, 1400);
    }
    return;
  }

  const turnCopyBtn = target.closest<HTMLButtonElement>(".turn-copy-btn");
  if (turnCopyBtn) {
    const turnId = turnCopyBtn.closest<HTMLElement>(".turn-card")?.dataset.turnId;
    const found =
      streamingTurn?.id === turnId ? streamingTurn : turns.find((t) => t.id === turnId);
    if (found && (await copyText(found.text))) {
      showToast("Copied message");
    }
    return;
  }

  const turnAgyBtn = target.closest<HTMLButtonElement>(".turn-send-agy-btn");
  if (turnAgyBtn) {
    const turnId = turnAgyBtn.closest<HTMLElement>(".turn-card")?.dataset.turnId;
    const found =
      streamingTurn?.id === turnId ? streamingTurn : turns.find((t) => t.id === turnId);
    if (found) {
      await sendTextToAntigravity(found.text);
    }
  }
});

errorDismissBtn.addEventListener("click", clearError);

promptInput.addEventListener("input", autoResizePromptInput);

promptInput.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter" && !ev.shiftKey) {
    ev.preventDefault();
    void handleSendPrompt();
  }
});

sendBtn.addEventListener("click", () => {
  void handleSendPrompt();
});

sendAgyBtn.addEventListener("click", () => {
  void sendTextToAntigravity(getLatestAssistantText());
});

modalCloseBtn.addEventListener("click", closeNewSessionModal);
modalCancelBtn.addEventListener("click", closeNewSessionModal);
newSessionModal.addEventListener("click", (ev) => {
  if (ev.target === newSessionModal) {
    closeNewSessionModal();
  }
});
newSessionForm.addEventListener("submit", (ev) => {
  void handleNewSessionSubmit(ev);
});

window.addEventListener("keydown", (ev) => {
  if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "k") {
    ev.preventDefault();
    if (isNarrowViewport()) {
      setDrawerOpen(true);
    } else {
      consoleShell.classList.remove("sidebar-collapsed");
    }
    sessionSearch.focus();
    sessionSearch.select();
  } else if (ev.key === "Escape") {
    if (activePopovers.some((p) => p.isOpen())) {
      for (const p of activePopovers) p.close();
    } else if (!newSessionModal.classList.contains("hidden")) {
      closeNewSessionModal();
    } else if (consoleShell.classList.contains("drawer-open")) {
      setDrawerOpen(false);
    }
  }
});

// Register MCP App handlers BEFORE connect()
app.ontoolinput = ({ arguments: args }) => {
  const typed = args as { sessionId?: string; cwd?: string } | undefined;
  if (typed?.cwd) {
    requestedCwd = typed.cwd;
  }
  if (typed?.sessionId) {
    selectedSessionId = typed.sessionId;
  }
};

app.ontoolresult = (result) => {
  const payload = (result.structuredContent ?? {}) as OpenConsolePayload;
  hydrateFromOpenConsoleResult(payload);
};

app.ontoolcancelled = () => {
  stopPolling();
};

app.onhostcontextchanged = (ctx) => {
  applyHostContext(ctx);
};

async function init(): Promise<void> {
  await app.connect();
  applyHostContext(app.getHostContext());

  const caps = app.getHostCapabilities();
  canSendToAntigravity = Boolean(caps?.message);
  updateSendToAntigravityButton();

  void fetchModels(false);

  if (sessions.length === 0) {
    await refreshSessions(true, false);
    if (selectedSessionId) {
      await loadSessionTranscript(selectedSessionId);
    }
  }

  refreshTimer = window.setInterval(() => {
    void refreshSessions(true, false);
  }, 3000);
}

window.addEventListener("beforeunload", () => {
  stopPolling();
  if (refreshTimer !== null) {
    window.clearInterval(refreshTimer);
  }
});

init().catch((err) => {
  showError(`Failed to connect MCP App host: ${err instanceof Error ? err.message : String(err)}`);
});
