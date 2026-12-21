import { t, getLanguage } from "../../shared/i18n/language";
import * as Dialog from "@radix-ui/react-dialog";
import { DismissableLayerBranch } from "@radix-ui/react-dismissable-layer";
import { siDocker } from "simple-icons";
import {
  ArrowDownToLine,
  Box,
  Copy,
  Cpu,
  Eraser,
  Download,
  FileJson,
  Globe2,
  HardDrive,
  Image as ImageIcon,
  ListRestart,
  LoaderCircle,
  MemoryStick,
  Network,
  Pencil,
  Play,
  Plus,
  Power,
  PowerOff,
  Pause,
  RadioTower,
  RefreshCw,
  Route,
  RotateCw,
  ScrollText,
  Save,
  Settings2,
  Square,
  Timer,
  Trash2,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
  type RefObject,
  type SVGProps,
} from "react";

import type { ConnectionProfile } from "../connections/connectionTypes";
import {
  dockerContainerAction,
  dockerContainerConnectNetwork,
  dockerContainerInspect,
  dockerContainerLogsSave,
  dockerContainerLogsStart,
  dockerContainerLogsStop,
  dockerContainerUpdateRestartPolicy,
  dockerEngineAction,
  dockerEngineReadConfig,
  dockerEngineSaveConfig,
  dockerEngineStatus,
  dockerImagePull,
  dockerImageRemove,
  dockerImageRun,
  dockerListContainers,
  dockerListImages,
  dockerListNetworks,
  networkDiagnosticRun,
  scheduledTaskDelete,
  scheduledTaskList,
  scheduledTaskRunNow,
  scheduledTaskSave,
  scheduledTaskSetEnabled,
} from "../../shared/tauri/commands";
import { selectDockerLogSavePath } from "../../shared/tauri/dialog";
import { hasTauriRuntime } from "../../shared/tauri/runtime";
import { listenDockerImagePullProgress, listenDockerLogStream } from "../../shared/tauri/events";
import {
  BufferedTextFlush,
  createTimeoutTextSchedule,
} from "../../shared/stream/bufferedTextFlush";
import { ConfirmDialog } from "../../shared/ui/ConfirmDialog";
import { AppSelect } from "../../shared/ui/AppSelect";
import { TabContextMenu, type TabContextMenuAction } from "../../shared/ui/TabContextMenu";
import { Tooltip } from "../../shared/ui/Tooltip";
import { TunnelPanel } from "../tunnels/TunnelPanel";
import { planDockerInitialRefresh, shouldRunDockerAutoRefresh } from "./dockerRefreshStrategy";
import { useVirtualViewport } from "../../shared/ui/useVirtualViewport";
import { calculateDockerVirtualWindow, dockerRowStep } from "./dockerVirtualization";
import type {
  DockerContainerAction,
  DockerContainerDetail,
  DockerContainerSummary,
  DockerEngineAction,
  DockerEngineConfigResult,
  DockerEngineStatus,
  DockerImagePullProgressEvent,
  DockerImagePullStatus,
  DockerImageRunKeyValue,
  DockerImageRunPort,
  DockerImageRunRequest,
  DockerImageRunVolume,
  DockerImageSummary,
  DockerLogStreamEvent,
  DockerLogsResult,
  DockerNetworkSummary,
  DockerRestartPolicyKind,
  NetworkDiagnosticKind,
  NetworkDiagnosticResult,
} from "./dockerTypes";
import type { ScheduledTaskInput, ScheduledTaskSummary } from "./scheduledTaskTypes";

type ToolboxView = "docker" | "tunnels" | "network" | "schedule";
type DockerView = "containers" | "images" | "engine";
type DockerRefreshKind = "containers" | "images" | "engine" | "engineConfig";

interface RefreshRunState {
  inFlight: boolean;
  pending: boolean;
  runId: number;
}

interface RefreshOptions {
  onlyIfMissing?: boolean;
  preserveDirty?: boolean;
  queueIfBusy?: boolean;
  silent?: boolean;
}

interface DockerImagePullTask {
  pullId: string;
  connectionId: string;
  image: string;
  status: DockerImagePullStatus;
  message: string;
  percent: number | null;
  currentLayer: string | null;
}

type DockerImageRunDraft = DockerImageRunRequest;

const DOCKER_LOG_FLUSH_DELAY_MS = 80;

interface DockerToolPanelProps {
  active: boolean;
  activeConnectionId?: string | null;
  connection: ConnectionProfile | null;
  connections?: ConnectionProfile[];
  onCopyText?: (text: string) => void | Promise<void>;
  onOpenContainerTerminal?: (container: DockerContainerSummary) => void;
}

const toolboxViews: Array<{ icon: LucideIcon; label: string; value: ToolboxView }> = [
  { icon: Box, label: "Docker", value: "docker" },
  { icon: Route, get label() { return t("隧道", "Tunnels"); }, value: "tunnels" },
  { icon: Network, get label() { return t("网络诊断", "Diagnostics"); }, value: "network" },
  { icon: Timer, get label() { return t("定时任务", "Cron jobs"); }, value: "schedule" },
];

const containerAutoRefreshMs = 10_000;
const imageAutoRefreshMs = 30_000;
const engineAutoRefreshMs = 30_000;
const networkDiagnosticOptions: Array<{
  icon: LucideIcon;
  label: string;
  value: NetworkDiagnosticKind;
}> = [
  { icon: RadioTower, label: "Ping", value: "ping" },
  { icon: Network, label: "TCP", value: "tcp" },
  { icon: Globe2, label: "DNS", value: "dns" },
  { icon: Route, get label() { return t("路由", "Route"); }, value: "trace" },
  { icon: ScrollText, label: "HTTP", value: "http" },
];
const dockerRestartPolicyOptions: Array<{ label: string; value: DockerRestartPolicyKind }> = [
  { label: "No", value: "no" },
  { label: "Always", value: "always" },
  { label: "Unless stopped", value: "unless-stopped" },
  { label: "On failure", value: "on-failure" },
];
const dockerRunDefaultNetworkValue = "__mx_default__";

interface DockerToolPanelCacheSnapshot {
  containers: DockerContainerSummary[];
  dockerView: DockerView;
  engineConfig: DockerEngineConfigResult | null;
  engineConfigDraft: string;
  engineStatus: DockerEngineStatus | null;
  images: DockerImageSummary[];
  lastContainersRefreshAt: number;
  lastEngineConfigRefreshAt: number;
  lastEngineRefreshAt: number;
  lastImagesRefreshAt: number;
  toolboxView: ToolboxView;
}

const dockerToolPanelCache = new Map<string, DockerToolPanelCacheSnapshot>();

function cachedDockerToolPanelState(connectionId: string | null): DockerToolPanelCacheSnapshot | null {
  return connectionId ? dockerToolPanelCache.get(connectionId) || null : null;
}

function updateDockerToolPanelCache(
  connectionId: string | null,
  patch: Partial<DockerToolPanelCacheSnapshot>,
) {
  if (!connectionId) {
    return;
  }
  const current = dockerToolPanelCache.get(connectionId);
  dockerToolPanelCache.set(connectionId, {
    containers: current?.containers || [],
    dockerView: current?.dockerView || "containers",
    engineConfig: current?.engineConfig || null,
    engineConfigDraft: current?.engineConfigDraft || "",
    engineStatus: current?.engineStatus || null,
    images: current?.images || [],
    lastContainersRefreshAt: current?.lastContainersRefreshAt || 0,
    lastEngineConfigRefreshAt: current?.lastEngineConfigRefreshAt || 0,
    lastEngineRefreshAt: current?.lastEngineRefreshAt || 0,
    lastImagesRefreshAt: current?.lastImagesRefreshAt || 0,
    toolboxView: current?.toolboxView || "docker",
    ...patch,
  });
}

function createRefreshRunState(): RefreshRunState {
  return {
    inFlight: false,
    pending: false,
    runId: 0,
  };
}

function formatDockerJsonConfig(content: string) {
  const trimmed = content.trim();
  if (!trimmed) {
    return "";
  }
  try {
    return `${JSON.stringify(JSON.parse(trimmed), null, 2)}\n`;
  } catch {
    return content;
  }
}

export function DockerToolPanel({
  active,
  activeConnectionId = null,
  connection,
  connections = [],
  onCopyText,
  onOpenContainerTerminal,
}: DockerToolPanelProps) {
  const initialConnectionId = connection?.id || null;
  const initialCacheRef = useRef<DockerToolPanelCacheSnapshot | null>(
    cachedDockerToolPanelState(initialConnectionId),
  );
  const initialCache = initialCacheRef.current;
  const [toolboxView, setToolboxView] = useState<ToolboxView>(initialCache?.toolboxView || "docker");
  const [dockerView, setDockerView] = useState<DockerView>(initialCache?.dockerView || "containers");
  const [containers, setContainers] = useState<DockerContainerSummary[]>(initialCache?.containers || []);
  const [images, setImages] = useState<DockerImageSummary[]>(initialCache?.images || []);
  const [engineStatus, setEngineStatus] = useState<DockerEngineStatus | null>(
    initialCache?.engineStatus || null,
  );
  const [engineConfig, setEngineConfig] = useState<DockerEngineConfigResult | null>(
    initialCache?.engineConfig || null,
  );
  const [engineConfigDraft, setEngineConfigDraft] = useState(initialCache?.engineConfigDraft || "");
  const [imagePullTasks, setImagePullTasks] = useState<DockerImagePullTask[]>([]);
  const [loadingContainers, setLoadingContainers] = useState(false);
  const [loadingImages, setLoadingImages] = useState(false);
  const [loadingEngine, setLoadingEngine] = useState(false);
  const [loadingEngineConfig, setLoadingEngineConfig] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [engineActionTarget, setEngineActionTarget] = useState<DockerEngineAction | null>(null);
  const [restartAfterSave, setRestartAfterSave] = useState(false);
  const [containerDeleteTarget, setContainerDeleteTarget] =
    useState<DockerContainerSummary | null>(null);
  const [imageDeleteTarget, setImageDeleteTarget] = useState<DockerImageSummary | null>(null);
  const [detailTarget, setDetailTarget] = useState<DockerContainerSummary | null>(null);
  const [containerDetail, setContainerDetail] = useState<DockerContainerDetail | null>(null);
  const [dockerNetworks, setDockerNetworks] = useState<DockerNetworkSummary[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailBusyKey, setDetailBusyKey] = useState<string | null>(null);
  const [restartPolicyDraft, setRestartPolicyDraft] =
    useState<DockerRestartPolicyKind>("no");
  const [networkDraft, setNetworkDraft] = useState("");
  const [logsTarget, setLogsTarget] = useState<DockerContainerSummary | null>(null);
  const [logsContent, setLogsContent] = useState("");
  const [logsStreamId, setLogsStreamId] = useState<string | null>(null);
  const [logsError, setLogsError] = useState<string | null>(null);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsStreaming, setLogsStreaming] = useState(false);
  const [logsPaused, setLogsPaused] = useState(false);
  const [followLogs, setFollowLogs] = useState(true);
  const [pullDialogOpen, setPullDialogOpen] = useState(false);
  const [pullImage, setPullImage] = useState("");
  const [pullError, setPullError] = useState<string | null>(null);
  const [pulling, setPulling] = useState(false);
  const [imageRunTarget, setImageRunTarget] = useState<DockerImageSummary | null>(null);
  const [imageRunDraft, setImageRunDraft] = useState<DockerImageRunDraft>(
    () => createImageRunDraft(""),
  );
  const [imageRunNetworks, setImageRunNetworks] = useState<DockerNetworkSummary[]>([]);
  const [imageRunNetworksLoading, setImageRunNetworksLoading] = useState(false);
  const [imageRunError, setImageRunError] = useState<string | null>(null);
  const [imageRunning, setImageRunning] = useState(false);
  const [diagnosticKind, setDiagnosticKind] = useState<NetworkDiagnosticKind>("ping");
  const [diagnosticTarget, setDiagnosticTarget] = useState("");
  const [diagnosticPort, setDiagnosticPort] = useState("443");
  const [diagnosticRunning, setDiagnosticRunning] = useState(false);
  const [diagnosticResult, setDiagnosticResult] = useState<NetworkDiagnosticResult | null>(null);
  const [diagnosticError, setDiagnosticError] = useState<string | null>(null);
  const [scheduledTasks, setScheduledTasks] = useState<ScheduledTaskSummary[]>([]);
  const [scheduledTasksLoading, setScheduledTasksLoading] = useState(false);
  const [scheduledTaskError, setScheduledTaskError] = useState<string | null>(null);
  const [scheduledTaskNotice, setScheduledTaskNotice] = useState<string | null>(null);
  const [scheduledTaskBusyKey, setScheduledTaskBusyKey] = useState<string | null>(null);
  const [scheduledTaskDraft, setScheduledTaskDraft] = useState<ScheduledTaskInput | null>(null);
  const [scheduledTaskDeleteTarget, setScheduledTaskDeleteTarget] =
    useState<ScheduledTaskSummary | null>(null);
  const [documentVisible, setDocumentVisible] = useState(
    () => document.visibilityState !== "hidden",
  );

  const connectionId = connection?.id || null;
  const containersRefreshRef = useRef<RefreshRunState>(createRefreshRunState());
  const imagesRefreshRef = useRef<RefreshRunState>(createRefreshRunState());
  const engineRefreshRef = useRef<RefreshRunState>(createRefreshRunState());
  const engineConfigRefreshRef = useRef<RefreshRunState>(createRefreshRunState());
  const engineConfigRef = useRef<DockerEngineConfigResult | null>(null);
  const engineConfigDraftRef = useRef("");
  const connectionIdRef = useRef<string | null>(connectionId);
  const logsStreamIdRef = useRef<string | null>(null);
  const logsContentBufferRef = useRef<BufferedTextFlush | null>(null);
  const logOutputRef = useRef<HTMLPreElement | null>(null);
  const dockerInitialLoadRef = useRef<Record<"containers" | "images", boolean>>({
    containers: Boolean(initialCache?.lastContainersRefreshAt),
    images: Boolean(initialCache?.lastImagesRefreshAt),
  });
  const engineInitialLoadRef = useRef(false);
  const scheduledTasksInitialLoadRef = useRef(false);
  const runningCount = useMemo(
    () => containers.filter((container) => isContainerRunning(container)).length,
    [containers],
  );
  const dockerAutoRefreshActive = active && toolboxView === "docker" && Boolean(connectionId) && documentVisible;

  useEffect(() => {
    engineConfigRef.current = engineConfig;
  }, [engineConfig]);

  useEffect(() => {
    engineConfigDraftRef.current = engineConfigDraft;
  }, [engineConfigDraft]);

  useEffect(() => {
    function handleVisibilityChange() {
      setDocumentVisible(document.visibilityState !== "hidden");
    }

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, []);

  useEffect(() => {
    connectionIdRef.current = connectionId;
    const cached = cachedDockerToolPanelState(connectionId);
    const previousStreamId = logsStreamIdRef.current;
    if (previousStreamId && hasTauriRuntime()) {
      void dockerContainerLogsStop(previousStreamId);
    }
    logsContentBufferRef.current?.discard();
    logsStreamIdRef.current = null;
    setToolboxView(cached?.toolboxView || "docker");
    setDockerView(cached?.dockerView || "containers");
    setContainers(cached?.containers || []);
    setImages(cached?.images || []);
    setEngineStatus(cached?.engineStatus || null);
    setEngineConfig(cached?.engineConfig || null);
    setEngineConfigDraft(cached?.engineConfigDraft || "");
    setError(null);
    setNotice(null);
    setLogsTarget(null);
    setLogsContent("");
    setLogsStreamId(null);
    setDetailTarget(null);
    setContainerDetail(null);
    setDockerNetworks([]);
    setDetailLoading(false);
    setDetailError(null);
    setDetailBusyKey(null);
    setRestartPolicyDraft("no");
    setNetworkDraft("");
    setLogsLoading(false);
    setLogsStreaming(false);
    setLogsPaused(false);
    setFollowLogs(true);
    setLogsError(null);
    setImagePullTasks([]);
    setImageRunTarget(null);
    setImageRunDraft(createImageRunDraft(""));
    setImageRunNetworks([]);
    setImageRunNetworksLoading(false);
    setImageRunError(null);
    setImageRunning(false);
    setDiagnosticResult(null);
    setDiagnosticError(null);
    setDiagnosticRunning(false);
    setScheduledTasks([]);
    setScheduledTasksLoading(false);
    setScheduledTaskError(null);
    setScheduledTaskNotice(null);
    setScheduledTaskBusyKey(null);
    setScheduledTaskDraft(null);
    setScheduledTaskDeleteTarget(null);
    setEngineActionTarget(null);
    setRestartAfterSave(false);
    dockerInitialLoadRef.current = {
      containers: Boolean(cached?.lastContainersRefreshAt),
      images: Boolean(cached?.lastImagesRefreshAt),
    };
    engineInitialLoadRef.current = false;
    scheduledTasksInitialLoadRef.current = false;
    containersRefreshRef.current = createRefreshRunState();
    imagesRefreshRef.current = createRefreshRunState();
    engineRefreshRef.current = createRefreshRunState();
    engineConfigRefreshRef.current = createRefreshRunState();
  }, [connectionId]);

  useEffect(() => {
    logsStreamIdRef.current = logsStreamId;
  }, [logsStreamId]);

  useEffect(() => {
    if (!hasTauriRuntime()) {
      return;
    }
    const textBuffer = new BufferedTextFlush({
      onFlush: (text) => {
        setLogsContent((content) => trimDockerLogContent(`${content}${text}`));
      },
      schedule: createTimeoutTextSchedule(DOCKER_LOG_FLUSH_DELAY_MS),
    });
    logsContentBufferRef.current = textBuffer;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listenDockerImagePullProgress((event) => {
      if (event.connection_id !== connectionId) {
        return;
      }
      applyImagePullProgress(event);
      if (event.status === "success") {
        void refreshImages();
        window.setTimeout(() => {
          if (!disposed) {
            setImagePullTasks((items) =>
              items.filter((item) => item.pullId !== event.pull_id),
            );
          }
        }, 2200);
      }
    }).then((nextUnlisten) => {
      if (disposed) {
        nextUnlisten();
      } else {
        unlisten = nextUnlisten;
      }
    });
    return () => {
      disposed = true;
      textBuffer.dispose();
      if (logsContentBufferRef.current === textBuffer) {
        logsContentBufferRef.current = null;
      }
      unlisten?.();
    };
  }, [connectionId]);

  useEffect(() => {
    if (!hasTauriRuntime()) {
      return;
    }
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listenDockerLogStream((event) => {
      if (disposed || event.stream_id !== logsStreamIdRef.current) {
        return;
      }
      applyDockerLogStreamEvent(event);
    }).then((nextUnlisten) => {
      if (disposed) {
        nextUnlisten();
      } else {
        unlisten = nextUnlisten;
      }
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!followLogs) {
      return;
    }
    scrollLogsToBottom();
  }, [logsContent, followLogs]);

  useEffect(() => {
    return () => {
      const streamId = logsStreamIdRef.current;
      if (streamId && hasTauriRuntime()) {
        void dockerContainerLogsStop(streamId);
      }
      logsStreamIdRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (dockerView === "engine") {
      return;
    }

    const cache = cachedDockerToolPanelState(connectionId);
    const plan = planDockerInitialRefresh({
      active,
      connectionId,
      documentVisible,
      dockerView,
      initialRefreshStarted: dockerInitialLoadRef.current[dockerView],
      lastContainersRefreshAt: cache?.lastContainersRefreshAt || 0,
      lastImagesRefreshAt: cache?.lastImagesRefreshAt || 0,
      now: Date.now(),
      toolboxView,
    });

    if (!plan) {
      if (dockerAutoRefreshActive) {
        dockerInitialLoadRef.current[dockerView] = true;
      }
      return;
    }

    const plannedView = dockerView;
    const timer = window.setTimeout(() => {
      dockerInitialLoadRef.current[plannedView] = true;
      if (plan.refreshContainers) {
        void refreshContainers({ silent: plan.silent });
      }
      if (plan.refreshImages) {
        void refreshImages({ silent: plan.silent });
      }
    }, plan.delayMs);
    return () => window.clearTimeout(timer);
  }, [active, connectionId, dockerAutoRefreshActive, dockerView, documentVisible, toolboxView]);

  useEffect(() => {
    if (
      !dockerAutoRefreshActive ||
      dockerView !== "engine" ||
      !connectionId ||
      engineInitialLoadRef.current
    ) {
      return;
    }
    engineInitialLoadRef.current = true;
    void refreshEngineView();
  }, [dockerAutoRefreshActive, dockerView, connectionId]);

  useEffect(() => {
    if (
      !shouldRunDockerAutoRefresh({
        active: dockerAutoRefreshActive,
        dockerView,
        refreshKind: "containers",
      })
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      void refreshContainers({ silent: true, queueIfBusy: true });
    }, containerAutoRefreshMs);
    return () => window.clearInterval(timer);
  }, [dockerAutoRefreshActive, dockerView, connectionId]);

  useEffect(() => {
    if (
      !shouldRunDockerAutoRefresh({
        active: dockerAutoRefreshActive,
        dockerView,
        refreshKind: "images",
      })
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      void refreshImages({ silent: true, queueIfBusy: true });
    }, imageAutoRefreshMs);
    return () => window.clearInterval(timer);
  }, [dockerAutoRefreshActive, dockerView, connectionId]);

  useEffect(() => {
    if (
      !shouldRunDockerAutoRefresh({
        active: dockerAutoRefreshActive,
        dockerView,
        refreshKind: "engine",
      })
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      void refreshEngineStatus({ silent: true, queueIfBusy: true });
      void refreshEngineConfig({ preserveDirty: true, silent: true, onlyIfMissing: true });
    }, engineAutoRefreshMs);
    return () => window.clearInterval(timer);
  }, [dockerAutoRefreshActive, dockerView, connectionId]);

  useEffect(() => {
    if (
      !active ||
      toolboxView !== "schedule" ||
      !connectionId ||
      scheduledTasksInitialLoadRef.current
    ) {
      return;
    }
    scheduledTasksInitialLoadRef.current = true;
    void refreshScheduledTasks();
  }, [active, toolboxView, connectionId]);

  if (!active) {
    return null;
  }

  async function refreshCurrentDockerView() {
    if (dockerView === "containers") {
      await refreshContainers();
      return;
    }
    if (dockerView === "images") {
      await refreshImages();
      return;
    }
    await refreshEngineView();
  }

  async function refreshContainers(options: RefreshOptions = {}) {
    if (!connectionId) {
      return;
    }
    await runRefresh("containers", containersRefreshRef.current, options, async (runId, requestConnectionId) => {
      if (!options.silent) {
        setLoadingContainers(true);
      }
      setError(null);
      try {
        const nextContainers = hasTauriRuntime()
          ? await dockerListContainers(requestConnectionId)
          : previewDockerContainers();
        if (isCurrentRefresh("containers", runId, requestConnectionId)) {
          setContainers(nextContainers);
          updateDockerToolPanelCache(requestConnectionId, {
            containers: nextContainers,
            lastContainersRefreshAt: Date.now(),
          });
        }
      } catch (nextError) {
        if (isCurrentRefresh("containers", runId, requestConnectionId)) {
          setError(formatDockerError(nextError));
        }
      } finally {
        if (isCurrentRefresh("containers", runId, requestConnectionId)) {
          setLoadingContainers(false);
        }
      }
    });
  }

  async function refreshImages(options: RefreshOptions = {}) {
    if (!connectionId) {
      return;
    }
    await runRefresh("images", imagesRefreshRef.current, options, async (runId, requestConnectionId) => {
      if (!options.silent) {
        setLoadingImages(true);
      }
      setError(null);
      try {
        const nextImages = hasTauriRuntime()
          ? await dockerListImages(requestConnectionId)
          : previewDockerImages();
        if (isCurrentRefresh("images", runId, requestConnectionId)) {
          setImages(nextImages);
          updateDockerToolPanelCache(requestConnectionId, {
            images: nextImages,
            lastImagesRefreshAt: Date.now(),
          });
        }
      } catch (nextError) {
        if (isCurrentRefresh("images", runId, requestConnectionId)) {
          setError(formatDockerError(nextError));
        }
      } finally {
        if (isCurrentRefresh("images", runId, requestConnectionId)) {
          setLoadingImages(false);
        }
      }
    });
  }

  async function refreshEngineView() {
    await Promise.all([
      refreshEngineStatus(),
      refreshEngineConfig({ preserveDirty: true }),
    ]);
  }

  async function refreshEngineStatus(options: RefreshOptions = {}) {
    if (!connectionId) {
      return;
    }
    await runRefresh("engine", engineRefreshRef.current, options, async (runId, requestConnectionId) => {
      if (!options.silent) {
        setLoadingEngine(true);
      }
      setError(null);
      try {
        const nextStatus = hasTauriRuntime()
          ? await dockerEngineStatus(requestConnectionId)
          : previewDockerEngineStatus();
        if (isCurrentRefresh("engine", runId, requestConnectionId)) {
          setEngineStatus(nextStatus);
          updateDockerToolPanelCache(requestConnectionId, {
            engineStatus: nextStatus,
            lastEngineRefreshAt: Date.now(),
          });
        }
      } catch (nextError) {
        if (isCurrentRefresh("engine", runId, requestConnectionId)) {
          setError(formatDockerError(nextError));
        }
      } finally {
        if (isCurrentRefresh("engine", runId, requestConnectionId)) {
          setLoadingEngine(false);
        }
      }
    });
  }

  async function refreshEngineConfig(options: RefreshOptions = {}) {
    if (!connectionId) {
      return;
    }
    if (options.onlyIfMissing && engineConfigRef.current) {
      return;
    }
    await runRefresh("engineConfig", engineConfigRefreshRef.current, options, async (runId, requestConnectionId) => {
      if (!options.silent) {
        setLoadingEngineConfig(true);
      }
      setError(null);
      try {
        const result = hasTauriRuntime()
          ? await dockerEngineReadConfig(requestConnectionId)
          : previewDockerEngineConfig();
        if (!isCurrentRefresh("engineConfig", runId, requestConnectionId)) {
          return;
        }
        const formattedContent = formatDockerJsonConfig(result.content);
        const formattedResult = {
          ...result,
          content: formattedContent,
        };
        const currentConfig = engineConfigRef.current;
        const draftDirty = Boolean(currentConfig && currentConfig.content !== engineConfigDraftRef.current);
        setEngineConfig(formattedResult);
        if (!options.preserveDirty || !draftDirty) {
          setEngineConfigDraft(formattedContent);
        }
        updateDockerToolPanelCache(requestConnectionId, {
          engineConfig: formattedResult,
          engineConfigDraft: !options.preserveDirty || !draftDirty
            ? formattedContent
            : engineConfigDraftRef.current,
          lastEngineConfigRefreshAt: Date.now(),
        });
      } catch (nextError) {
        if (isCurrentRefresh("engineConfig", runId, requestConnectionId)) {
          setError(formatDockerError(nextError));
        }
      } finally {
        if (isCurrentRefresh("engineConfig", runId, requestConnectionId)) {
          setLoadingEngineConfig(false);
        }
      }
    });
  }

  async function runRefresh(
    kind: DockerRefreshKind,
    state: RefreshRunState,
    options: RefreshOptions,
    task: (runId: number, requestConnectionId: string) => Promise<void>,
  ) {
    if (!connectionId) {
      return;
    }
    if (state.inFlight) {
      if (options.queueIfBusy) {
        state.pending = true;
      }
      return;
    }

    state.inFlight = true;
    state.pending = false;
    state.runId += 1;
    const runId = state.runId;
    const requestConnectionId = connectionId;
    await task(runId, requestConnectionId);
    state.inFlight = false;

    if (state.pending && connectionIdRef.current === requestConnectionId) {
      state.pending = false;
      await runRefresh(kind, state, { ...options, queueIfBusy: false }, task);
    }
  }

  function isCurrentRefresh(
    kind: DockerRefreshKind,
    runId: number,
    requestConnectionId: string,
  ) {
    return (
      connectionIdRef.current === requestConnectionId &&
      refreshStateForKind(kind).runId === runId
    );
  }

  function refreshStateForKind(kind: DockerRefreshKind) {
    if (kind === "containers") {
      return containersRefreshRef.current;
    }
    if (kind === "images") {
      return imagesRefreshRef.current;
    }
    if (kind === "engine") {
      return engineRefreshRef.current;
    }
    return engineConfigRefreshRef.current;
  }

  function changeToolboxView(view: ToolboxView) {
    setToolboxView(view);
    updateDockerToolPanelCache(connectionId, { toolboxView: view });
  }

  function changeDockerView(view: DockerView) {
    setDockerView(view);
    updateDockerToolPanelCache(connectionId, { dockerView: view });
  }

  function changeEngineConfigDraft(value: string) {
    setEngineConfigDraft(value);
    updateDockerToolPanelCache(connectionId, { engineConfigDraft: value });
  }

  async function runContainerAction(
    container: DockerContainerSummary,
    action: DockerContainerAction,
  ) {
    if (!connectionId) {
      return;
    }
    const nextBusyKey = `${action}:${container.id}`;
    setBusyKey(nextBusyKey);
    setError(null);
    setNotice(null);
    try {
      const result = hasTauriRuntime()
        ? await dockerContainerAction(connectionId, container.id, action)
        : previewDockerActionResult(action);
      setNotice(result.message);
      await refreshContainers();
    } catch (nextError) {
      setError(formatDockerError(nextError));
      await refreshContainers();
    } finally {
      setBusyKey(null);
    }
  }

  async function confirmRemoveContainer() {
    if (!containerDeleteTarget) {
      return;
    }
    await runContainerAction(containerDeleteTarget, "remove");
    setContainerDeleteTarget(null);
  }

  async function confirmRemoveImage() {
    if (!connectionId || !imageDeleteTarget) {
      return;
    }
    const target = imageDeleteTarget;
    setBusyKey(`image-remove:${target.id}`);
    setError(null);
    setNotice(null);
    try {
      const result = hasTauriRuntime()
        ? await dockerImageRemove(connectionId, target.id)
        : { ok: true, message: t("镜像已删除。", "Image deleted."), output: null };
      setNotice(result.message);
      await refreshImages();
    } catch (nextError) {
      setError(formatDockerError(nextError));
      await refreshImages();
    } finally {
      setBusyKey(null);
      setImageDeleteTarget(null);
    }
  }

  async function runEngineAction(action: DockerEngineAction) {
    if (!connectionId) {
      return;
    }
    setBusyKey(`engine:${action}`);
    setError(null);
    setNotice(null);
    try {
      const result = hasTauriRuntime()
        ? await dockerEngineAction(connectionId, action)
        : previewDockerEngineAction(action);
      setNotice(result.message);
      await refreshEngineStatus();
    } catch (nextError) {
      setError(formatDockerError(nextError));
      await refreshEngineStatus();
    } finally {
      setBusyKey(null);
      setEngineActionTarget(null);
    }
  }

  async function saveEngineConfig(shouldRestart: boolean) {
    if (!connectionId) {
      return;
    }
    let normalized: string;
    try {
      normalized = `${JSON.stringify(JSON.parse(engineConfigDraft), null, 2)}\n`;
    } catch {
      setError(t("Docker 配置不是合法 JSON。", "Invalid Docker JSON."));
      return;
    }

    setBusyKey(shouldRestart ? "engine:save-restart" : "engine:save");
    setError(null);
    setNotice(null);
    try {
      const result = hasTauriRuntime()
        ? await dockerEngineSaveConfig(connectionId, normalized)
        : { ok: true, message: t("Docker 配置已保存。", "Docker settings saved."), output: null };
      setEngineConfigDraft(normalized);
      setEngineConfig((current) => ({
        content: normalized,
        exists: true,
        path: current?.path || "/etc/docker/daemon.json",
      }));
      updateDockerToolPanelCache(connectionId, {
        engineConfig: {
          content: normalized,
          exists: true,
          path: engineConfig?.path || "/etc/docker/daemon.json",
        },
        engineConfigDraft: normalized,
      });
      if (shouldRestart) {
        const restartResult = hasTauriRuntime()
          ? await dockerEngineAction(connectionId, "restart")
          : previewDockerEngineAction("restart");
        setNotice(`${result.message}${restartResult.message}`);
        await refreshEngineStatus();
      } else {
        setNotice(result.message);
      }
    } catch (nextError) {
      setError(formatDockerError(nextError));
    } finally {
      setBusyKey(null);
      setRestartAfterSave(false);
    }
  }

  async function openContainerDetail(container: DockerContainerSummary) {
    setDetailTarget(container);
    setContainerDetail(null);
    setDockerNetworks([]);
    setDetailError(null);
    setNetworkDraft("");
    await loadContainerDetail(container);
  }

  async function loadContainerDetail(container = detailTarget) {
    if (!connectionId || !container) {
      return;
    }
    setDetailLoading(true);
    setDetailError(null);
    try {
      const [detail, networks] = hasTauriRuntime()
        ? await Promise.all([
            dockerContainerInspect(connectionId, container.id),
            dockerListNetworks(connectionId),
          ])
        : [previewDockerContainerDetail(container), previewDockerNetworks()];
      setContainerDetail(detail);
      setDockerNetworks(networks);
      setRestartPolicyDraft(normalizeRestartPolicyKind(detail.restart_policy.name));
      const connectedNames = new Set(detail.networks.map((network) => network.name));
      const firstAvailableNetwork = networks.find((network) => !connectedNames.has(network.name));
      setNetworkDraft(firstAvailableNetwork?.id || firstAvailableNetwork?.name || "");
    } catch (nextError) {
      setDetailError(formatDockerError(nextError));
    } finally {
      setDetailLoading(false);
    }
  }

  function closeContainerDetail() {
    setDetailTarget(null);
    setContainerDetail(null);
    setDockerNetworks([]);
    setDetailError(null);
    setDetailBusyKey(null);
    setNetworkDraft("");
    setRestartPolicyDraft("no");
  }

  async function updateContainerRestartPolicy() {
    if (!connectionId || !detailTarget) {
      return;
    }
    setDetailBusyKey("restart-policy");
    setDetailError(null);
    try {
      const result = hasTauriRuntime()
        ? await dockerContainerUpdateRestartPolicy(
            connectionId,
            detailTarget.id,
            restartPolicyDraft,
          )
        : { ok: true, message: t("容器重启策略已更新。", "Restart policy updated."), output: null };
      setNotice(result.message);
      await loadContainerDetail(detailTarget);
      await refreshContainers({ silent: true });
    } catch (nextError) {
      setDetailError(formatDockerError(nextError));
    } finally {
      setDetailBusyKey(null);
    }
  }

  async function connectContainerNetwork(networkId = networkDraft) {
    if (!connectionId || !detailTarget || !networkId) {
      setDetailError(t("请选择要加入的 Docker 网络。", "Select a Docker network."));
      return;
    }
    setDetailBusyKey("network-connect");
    setDetailError(null);
    try {
      const result = hasTauriRuntime()
        ? await dockerContainerConnectNetwork(connectionId, detailTarget.id, networkId)
        : { ok: true, message: t("容器已加入网络。", "Container joined the network."), output: null };
      setNotice(result.message);
      await loadContainerDetail(detailTarget);
      await refreshContainers({ silent: true });
    } catch (nextError) {
      setDetailError(formatDockerError(nextError));
    } finally {
      setDetailBusyKey(null);
    }
  }

  async function openLogs(container: DockerContainerSummary) {
    await startLogsStream(container, 300, true);
  }

  async function startLogsStream(
    container: DockerContainerSummary,
    tail: number,
    resetContent: boolean,
  ) {
    if (!connectionId) {
      return;
    }
    const previousStreamId = logsStreamIdRef.current;
    if (previousStreamId && hasTauriRuntime()) {
      void dockerContainerLogsStop(previousStreamId);
    }
    if (resetContent) {
      logsContentBufferRef.current?.discard();
    } else {
      logsContentBufferRef.current?.flush();
    }
    const streamId = createDockerLogStreamId(container.id);
    logsStreamIdRef.current = streamId;
    setLogsTarget(container);
    setLogsStreamId(streamId);
    if (resetContent) {
      setLogsContent("");
    }
    setLogsError(null);
    setLogsStreaming(false);
    setLogsPaused(false);
    setFollowLogs(true);
    setLogsLoading(true);

    if (!hasTauriRuntime()) {
      const preview = previewDockerLogs(container);
      if (resetContent) {
        setLogsContent(preview.content);
      }
      setLogsLoading(false);
      setLogsStreaming(true);
      return;
    }

    try {
      await dockerContainerLogsStart(connectionId, container.id, streamId, tail);
      setLogsStreaming(true);
    } catch (nextError) {
      if (logsStreamIdRef.current === streamId) {
        setLogsError(formatDockerError(nextError));
        setLogsStreamId(null);
        logsStreamIdRef.current = null;
        setLogsPaused(false);
      }
    } finally {
      if (logsStreamIdRef.current === streamId) {
        setLogsLoading(false);
      }
    }
  }

  async function closeLogs() {
    const streamId = logsStreamIdRef.current;
    if (streamId && hasTauriRuntime()) {
      void dockerContainerLogsStop(streamId);
    }
    logsStreamIdRef.current = null;
    logsContentBufferRef.current?.discard();
    setLogsTarget(null);
    setLogsStreamId(null);
    setLogsContent("");
    setLogsError(null);
    setLogsLoading(false);
    setLogsStreaming(false);
    setLogsPaused(false);
    setFollowLogs(true);
  }

  function restartLogs() {
    if (logsTarget) {
      logsContentBufferRef.current?.discard();
      void openLogs(logsTarget);
    }
  }

  async function pauseLogStreaming() {
    const streamId = logsStreamIdRef.current;
    if (streamId && hasTauriRuntime()) {
      void dockerContainerLogsStop(streamId);
    }
    logsContentBufferRef.current?.flush();
    logsStreamIdRef.current = null;
    setLogsStreamId(null);
    setLogsLoading(false);
    setLogsStreaming(false);
    setLogsPaused(true);
  }

  function enableLogStreaming() {
    if (logsTarget) {
      void startLogsStream(logsTarget, 0, false);
    }
  }

  async function submitPullImage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!connectionId) {
      return;
    }
    const image = pullImage.trim();
    if (!image) {
      setPullError(t("请输入镜像名称。", "Enter an image name."));
      return;
    }
    const pullId = createDockerPullId();
    const nextTask: DockerImagePullTask = {
      pullId,
      connectionId,
      image,
      status: "running",
      message: t("等待 Docker 返回拉取进度。", "Waiting for pull progress."),
      percent: null,
      currentLayer: null,
    };
    setPulling(true);
    setPullError(null);
    setError(null);
    setNotice(null);
    setDockerView("images");
    setImagePullTasks((items) => [
      nextTask,
      ...items.filter((item) => item.pullId !== pullId && item.image !== image),
    ]);
    setPullDialogOpen(false);
    setPullImage("");
    try {
      const result = hasTauriRuntime()
        ? await dockerImagePull(connectionId, image, pullId)
        : await previewDockerPullTask(pullId, connectionId, image, applyImagePullProgress);
      setNotice(result.message);
      await refreshImages();
      window.setTimeout(() => {
        setImagePullTasks((items) => items.filter((item) => item.pullId !== pullId));
      }, 2200);
    } catch (nextError) {
      const message = formatDockerError(nextError);
      setImagePullTasks((items) =>
        items.map((item) =>
          item.pullId === pullId
            ? { ...item, status: "failed", message, percent: null, currentLayer: null }
            : item,
        ),
      );
    } finally {
      setPulling(false);
    }
  }

  function openImageRun(image: DockerImageSummary) {
    const nextDraft = createImageRunDraft(formatImageReference(image));
    setImageRunTarget(image);
    setImageRunDraft(nextDraft);
    setImageRunError(null);
    setNotice(null);
    setError(null);
    void loadImageRunNetworks();
  }

  async function loadImageRunNetworks() {
    if (!connectionId) {
      return;
    }
    setImageRunNetworksLoading(true);
    try {
      const networks = hasTauriRuntime()
        ? await dockerListNetworks(connectionId)
        : previewDockerNetworks();
      setImageRunNetworks(networks);
      const preferredNetwork = preferredDockerRunNetwork(networks);
      setImageRunDraft((current) => ({
        ...current,
        network:
          current.network && current.network !== dockerRunDefaultNetworkValue
            ? current.network
            : preferredNetwork,
      }));
    } catch (nextError) {
      setImageRunError(formatDockerError(nextError));
    } finally {
      setImageRunNetworksLoading(false);
    }
  }

  async function submitImageRun(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!connectionId) {
      return;
    }
    const normalized = normalizeImageRunDraft(imageRunDraft);
    if (typeof normalized === "string") {
      setImageRunError(normalized);
      return;
    }

    setImageRunning(true);
    setImageRunError(null);
    setError(null);
    setNotice(null);
    try {
      const result = hasTauriRuntime()
        ? await dockerImageRun(connectionId, normalized)
        : { ok: true, message: t("容器已启动。", "Container started."), output: "preview-container" };
      setNotice(result.message);
      setImageRunTarget(null);
      setImageRunDraft(createImageRunDraft(""));
      await refreshContainers();
      setDockerView("containers");
    } catch (nextError) {
      setImageRunError(formatDockerError(nextError));
    } finally {
      setImageRunning(false);
    }
  }

  function closeImageRunDialog() {
    if (imageRunning) {
      return;
    }
    setImageRunTarget(null);
    setImageRunDraft(createImageRunDraft(""));
    setImageRunNetworks([]);
    setImageRunNetworksLoading(false);
    setImageRunError(null);
  }

  function applyImagePullProgress(event: DockerImagePullProgressEvent) {
    setImagePullTasks((items) => {
      const nextTask: DockerImagePullTask = {
        pullId: event.pull_id,
        connectionId: event.connection_id,
        image: event.image,
        status: event.status,
        message: event.message,
        percent: event.percent ?? null,
        currentLayer: event.current_layer ?? null,
      };
      const existingIndex = items.findIndex((item) => item.pullId === event.pull_id);
      if (existingIndex === -1) {
        return [nextTask, ...items];
      }
      return items.map((item, index) => (index === existingIndex ? nextTask : item));
    });
  }

  function applyDockerLogStreamEvent(event: DockerLogStreamEvent) {
    if (event.kind === "chunk") {
      const chunk = stripAnsiControlCodes(event.content || "");
      if (!chunk) {
        return;
      }
      logsContentBufferRef.current?.append(chunk);
      setLogsLoading(false);
      setLogsStreaming(true);
      return;
    }

    logsContentBufferRef.current?.flush();
    setLogsLoading(false);
    setLogsStreaming(false);
    if (event.kind === "error") {
      setLogsError(event.message || t("Docker 容器日志读取失败。", "Could not read container logs."));
    }
  }

  function scrollLogsToBottom() {
    window.requestAnimationFrame(() => {
      const output = logOutputRef.current;
      if (!output) {
        return;
      }
      output.scrollTop = output.scrollHeight;
    });
  }

  function handleLogOutputScroll() {
    const output = logOutputRef.current;
    if (!output) {
      return;
    }
    const distanceToBottom = output.scrollHeight - output.scrollTop - output.clientHeight;
    if (distanceToBottom < 24) {
      setFollowLogs(true);
    } else {
      setFollowLogs(false);
    }
  }

  function resumeLogFollowing() {
    setFollowLogs(true);
    scrollLogsToBottom();
  }

  function clearLogs() {
    logsContentBufferRef.current?.discard();
    setLogsContent("");
    setLogsError(null);
  }

  async function runNetworkDiagnostic(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (!connectionId) {
      setDiagnosticError(t("请先打开一个 SSH 会话。", "Open an SSH session first."));
      return;
    }
    const target = diagnosticTarget.trim();
    if (!target) {
      setDiagnosticError(t("请输入诊断目标。", "Enter a target."));
      return;
    }
    const portValue = Number(diagnosticPort);
    if (
      diagnosticKind === "tcp" &&
      (!Number.isInteger(portValue) || portValue < 1 || portValue > 65535)
    ) {
      setDiagnosticError(t("请输入 1-65535 之间的 TCP 端口。", "Enter a TCP port from 1 to 65535."));
      return;
    }

    setDiagnosticRunning(true);
    setDiagnosticError(null);
    setDiagnosticResult(null);
    try {
      const request = {
        kind: diagnosticKind,
        target,
        port: diagnosticKind === "tcp" ? portValue : null,
      };
      const result = hasTauriRuntime()
        ? await networkDiagnosticRun(connectionId, request)
        : createPreviewNetworkDiagnosticResult(request);
      setDiagnosticResult(result);
    } catch (nextError) {
      setDiagnosticError(formatDockerError(nextError));
    } finally {
      setDiagnosticRunning(false);
    }
  }

  function resetNetworkDiagnostic() {
    setDiagnosticTarget("");
    setDiagnosticPort("443");
    setDiagnosticResult(null);
    setDiagnosticError(null);
  }

  async function refreshScheduledTasks() {
    if (!connectionId) {
      return;
    }
    setScheduledTasksLoading(true);
    setScheduledTaskError(null);
    try {
      const nextTasks = hasTauriRuntime()
        ? await scheduledTaskList(connectionId)
        : previewScheduledTasks();
      setScheduledTasks(nextTasks);
    } catch (nextError) {
      setScheduledTaskError(formatDockerError(nextError));
    } finally {
      setScheduledTasksLoading(false);
    }
  }

  function openNewScheduledTask() {
    setScheduledTaskDraft({
      id: null,
      name: "",
      cron: "0 9 * * *",
      command: "",
      enabled: true,
    });
    setScheduledTaskError(null);
    setScheduledTaskNotice(null);
  }

  function editScheduledTask(task: ScheduledTaskSummary) {
    setScheduledTaskDraft({
      id: task.id,
      name: task.name,
      cron: task.cron,
      command: task.command,
      enabled: task.enabled,
    });
    setScheduledTaskError(null);
    setScheduledTaskNotice(null);
  }

  function changeScheduledTaskDraft(patch: Partial<ScheduledTaskInput>) {
    setScheduledTaskDraft((current) => (current ? { ...current, ...patch } : current));
  }

  async function submitScheduledTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!connectionId || !scheduledTaskDraft) {
      return;
    }
    const draft = {
      ...scheduledTaskDraft,
      name: scheduledTaskDraft.name.trim(),
      cron: scheduledTaskDraft.cron.trim(),
      command: scheduledTaskDraft.command.trim(),
    };
    if (!draft.name) {
      setScheduledTaskError(t("请输入任务名称。", "Enter a job name."));
      return;
    }
    if (!draft.cron) {
      setScheduledTaskError(t("请输入 cron 表达式。", "Enter a cron expression."));
      return;
    }
    if (!draft.command) {
      setScheduledTaskError(t("请输入要执行的命令。", "Enter a command."));
      return;
    }

    setScheduledTaskBusyKey("save");
    setScheduledTaskError(null);
    setScheduledTaskNotice(null);
    try {
      const saved = hasTauriRuntime()
        ? await scheduledTaskSave(connectionId, draft)
        : previewSaveScheduledTask(scheduledTasks, draft);
      setScheduledTasks((items) => upsertScheduledTask(items, saved));
      setScheduledTaskDraft(null);
      setScheduledTaskNotice(draft.id ? t("定时任务已更新。", "Job updated.") : t("定时任务已创建。", "Job created."));
    } catch (nextError) {
      setScheduledTaskError(formatDockerError(nextError));
    } finally {
      setScheduledTaskBusyKey(null);
    }
  }

  async function toggleScheduledTask(task: ScheduledTaskSummary) {
    if (!connectionId) {
      return;
    }
    const enabled = !task.enabled;
    setScheduledTaskBusyKey(`toggle:${task.id}`);
    setScheduledTaskError(null);
    setScheduledTaskNotice(null);
    try {
      const updated = hasTauriRuntime()
        ? await scheduledTaskSetEnabled(connectionId, task.id, enabled)
        : { ...task, enabled, updated_at: previewTimestamp() };
      setScheduledTasks((items) => upsertScheduledTask(items, updated));
      setScheduledTaskNotice(enabled ? t("定时任务已启用。", "Job enabled.") : t("定时任务已停用。", "Job disabled."));
    } catch (nextError) {
      setScheduledTaskError(formatDockerError(nextError));
    } finally {
      setScheduledTaskBusyKey(null);
    }
  }

  async function runScheduledTaskNow(task: ScheduledTaskSummary) {
    if (!connectionId) {
      return;
    }
    setScheduledTaskBusyKey(`run:${task.id}`);
    setScheduledTaskError(null);
    setScheduledTaskNotice(null);
    try {
      const result = hasTauriRuntime()
        ? await scheduledTaskRunNow(connectionId, task.id)
        : previewRunScheduledTask(task);
      setScheduledTaskNotice(result.message);
      if (hasTauriRuntime()) {
        await refreshScheduledTasks();
      } else {
        setScheduledTasks((items) =>
          upsertScheduledTask(items, {
            ...task,
            last_run: {
              started_at: new Date().toISOString(),
              exit_code: result.ok ? 0 : 1,
              status: result.ok ? "success" : "failed",
              output_preview: result.output || "",
            },
          }),
        );
      }
    } catch (nextError) {
      setScheduledTaskError(formatDockerError(nextError));
      await refreshScheduledTasks();
    } finally {
      setScheduledTaskBusyKey(null);
    }
  }

  async function confirmDeleteScheduledTask() {
    if (!connectionId || !scheduledTaskDeleteTarget) {
      return;
    }
    const target = scheduledTaskDeleteTarget;
    setScheduledTaskBusyKey(`delete:${target.id}`);
    setScheduledTaskError(null);
    setScheduledTaskNotice(null);
    try {
      const result = hasTauriRuntime()
        ? await scheduledTaskDelete(connectionId, target.id)
        : { ok: true, message: t("定时任务已删除。", "Job deleted."), output: null };
      setScheduledTasks((items) => items.filter((item) => item.id !== target.id));
      if (scheduledTaskDraft?.id === target.id) {
        setScheduledTaskDraft(null);
      }
      setScheduledTaskNotice(result.message);
    } catch (nextError) {
      setScheduledTaskError(formatDockerError(nextError));
      await refreshScheduledTasks();
    } finally {
      setScheduledTaskBusyKey(null);
      setScheduledTaskDeleteTarget(null);
    }
  }

  async function copyDiagnosticOutput() {
    const content = formatNetworkDiagnosticOutput(diagnosticResult);
    if (!content) {
      setDiagnosticError(t("当前没有可复制的诊断输出。", "No diagnostic output to copy."));
      return;
    }
    await copyValue(content, t("诊断输出", "Diagnostic output"));
  }

  async function copyValue(value: string, label: string) {
    try {
      if (onCopyText) {
        await onCopyText(value);
      } else {
        await navigator.clipboard?.writeText(value);
      }
      setNotice(t("已复制{0}。", "Copied {0}.", label));
    } catch (nextError) {
      setError(t("复制失败：{0}", "Copy failed: {0}", formatDockerError(nextError)));
    }
  }

  async function copyLogs() {
    if (!logsContent.trim()) {
      setLogsError(t("当前没有可复制的日志。", "No logs to copy."));
      return;
    }
    await copyValue(logsContent, t("日志", "Logs"));
  }

  async function downloadLogs() {
    if (!logsTarget || !logsContent.trim()) {
      setLogsError(t("当前没有可下载的日志。", "No logs to download."));
      return;
    }
    const fileName = dockerLogFileName(logsTarget);
    try {
      if (!hasTauriRuntime()) {
        downloadBrowserTextFile(fileName, logsContent);
        setLogsError(null);
        setNotice(t("日志已下载。", "Logs downloaded."));
        return;
      }
      const localPath = await selectDockerLogSavePath(fileName);
      if (!localPath) {
        return;
      }
      await dockerContainerLogsSave(localPath, logsContent);
      setLogsError(null);
      setNotice(t("日志已保存：{0}", "Logs saved to {0}", localPath));
    } catch (nextError) {
      setLogsError(formatDockerError(nextError));
    }
  }

  return (
    <section className="toolbox-tool" aria-label={t("工具", "Tools")}>
      <header className="toolbox-head">
        <div className="toolbox-title">
          <strong>{t("工具", "Tools")}</strong>
          <span>{connection ? t("{0} · 远端工具箱", "{0} · Remote tools", connection.name) : t("打开 SSH 会话后可用", "Open an SSH session")}</span>
        </div>
      </header>

      <nav className="toolbox-mode-tabs" aria-label={t("工具类型", "Tool type")}>
        {toolboxViews.map((item) => {
          const Icon = item.icon;
          return (
            <button
              className={toolboxView === item.value ? "active" : ""}
              key={item.value}
              type="button"
              onClick={() => changeToolboxView(item.value)}
            >
              <Icon className="ui-icon" aria-hidden="true" />
              {item.label}
            </button>
          );
        })}
      </nav>

      {toolboxView === "docker" ? (
        <div className="docker-tool">
          <header className="docker-tool-summary">
            <div>
              <strong>Docker</strong>
              <span>
                {connection
                  ? t("容器 {0} 个 · 运行 {1} 个 · 镜像 {2} 个", "{0} containers · {1} running · {2} images", containers.length.toString(), runningCount.toString(), images.length.toString())
                  : t("需要当前 SSH 连接", "SSH required")}
              </span>
            </div>
            <Tooltip label={t("刷新 Docker 数据", "Refresh Docker")}>
              <button
                className="toolbox-icon-button"
                type="button"
                aria-label={t("刷新 Docker 数据", "Refresh Docker")}
                disabled={!connection || loadingContainers || loadingImages}
                onClick={() => void refreshCurrentDockerView()}
              >
                <RefreshCw
                  className={`ui-icon ${loadingContainers || loadingImages ? "spin" : ""}`}
                  aria-hidden="true"
                />
              </button>
            </Tooltip>
          </header>

          <div className="docker-view-tabs" aria-label={t("Docker 视图", "Docker view")}>
            <button
              className={dockerView === "containers" ? "active" : ""}
              type="button"
              onClick={() => changeDockerView("containers")}
            >
              <Box className="ui-icon" aria-hidden="true" />
              {t("容器", "Containers")}
            </button>
            <button
              className={dockerView === "images" ? "active" : ""}
              type="button"
              onClick={() => changeDockerView("images")}
            >
              <ImageIcon className="ui-icon" aria-hidden="true" />
              {t("镜像", "Images")}
            </button>
            <button
              className={dockerView === "engine" ? "active" : ""}
              type="button"
              onClick={() => changeDockerView("engine")}
            >
              <DockerBrandIcon className="ui-icon" aria-hidden="true" />
              {t("引擎", "Engine")}
            </button>
          </div>

          {error ? <div className="docker-inline-error">{error}</div> : null}
          {notice ? <div className="docker-inline-notice">{notice}</div> : null}

          {!connection ? (
            <ToolboxEmptyState
              icon={Box}
              title={t("暂无 SSH 会话", "No SSH session")}
              description={t("打开或切换到一个 SSH 会话后，可以查看远端 Docker 容器和镜像。", "Open an SSH session to view remote containers and images.")}
            />
          ) : dockerView === "containers" ? (
            <ContainerList
              busyKey={busyKey}
              containers={containers}
              loading={loadingContainers}
              onCopy={(container) => void copyValue(container.name || container.id, t("容器名称", "Container name"))}
              onInspect={(container) => void openContainerDetail(container)}
              onLogs={(container) => void openLogs(container)}
              onOpenTerminal={onOpenContainerTerminal}
              onRefresh={() => void refreshContainers()}
              onRemove={setContainerDeleteTarget}
              onRunAction={(container, action) => void runContainerAction(container, action)}
            />
          ) : dockerView === "images" ? (
            <ImageList
              busyKey={busyKey}
              images={images}
              pullDisabled={pulling}
              pullTasks={imagePullTasks}
              loading={loadingImages}
              onCopy={(image) => void copyValue(formatImageReference(image), t("镜像名称", "Image name"))}
              onCopyPullImage={(image) => void copyValue(image, t("镜像名称", "Image name"))}
              onDismissPullTask={(pullId) =>
                setImagePullTasks((items) => items.filter((item) => item.pullId !== pullId))
              }
              onPull={() => {
                setPullError(null);
                setPullDialogOpen(true);
              }}
              onRefresh={() => void refreshImages()}
              onRemove={setImageDeleteTarget}
              onRun={openImageRun}
            />
          ) : (
            <DockerEngineView
              busyKey={busyKey}
              config={engineConfig}
              configDraft={engineConfigDraft}
              loading={loadingEngine}
              loadingConfig={loadingEngineConfig}
              status={engineStatus}
              onAction={(action) => {
                if (action === "start") {
                  void runEngineAction(action);
                } else {
                  setEngineActionTarget(action);
                }
              }}
              onChangeConfig={changeEngineConfigDraft}
              onRefresh={refreshEngineStatus}
              onRefreshConfig={refreshEngineConfig}
              onSave={() => void saveEngineConfig(false)}
              onSaveRestart={() => setRestartAfterSave(true)}
            />
          )}
        </div>
      ) : toolboxView === "tunnels" ? (
        <TunnelPanel
          activeConnectionId={activeConnectionId || connectionId}
          connections={connections}
        />
      ) : toolboxView === "network" ? (
        <NetworkDiagnosticsView
          connection={connection}
          error={diagnosticError}
          kind={diagnosticKind}
          port={diagnosticPort}
          result={diagnosticResult}
          running={diagnosticRunning}
          target={diagnosticTarget}
          onChangeKind={(kind) => {
            setDiagnosticKind(kind);
            setDiagnosticError(null);
            setDiagnosticResult(null);
          }}
          onChangePort={setDiagnosticPort}
          onChangeTarget={setDiagnosticTarget}
          onCopyOutput={() => void copyDiagnosticOutput()}
          onReset={resetNetworkDiagnostic}
          onRun={(event) => void runNetworkDiagnostic(event)}
        />
      ) : (
        <ScheduledTasksView
          busyKey={scheduledTaskBusyKey}
          connection={connection}
          draft={scheduledTaskDraft}
          error={scheduledTaskError}
          loading={scheduledTasksLoading}
          notice={scheduledTaskNotice}
          tasks={scheduledTasks}
          onCancelEdit={() => setScheduledTaskDraft(null)}
          onChangeDraft={changeScheduledTaskDraft}
          onDelete={setScheduledTaskDeleteTarget}
          onEdit={editScheduledTask}
          onNew={openNewScheduledTask}
          onRefresh={() => void refreshScheduledTasks()}
          onRunNow={(task) => void runScheduledTaskNow(task)}
          onSubmit={submitScheduledTask}
          onToggle={(task) => void toggleScheduledTask(task)}
        />
      )}

      <DockerLogsDialog
        content={logsContent}
        loading={logsLoading}
        outputRef={logOutputRef}
        following={followLogs}
        paused={logsPaused}
        streaming={logsStreaming}
        target={logsTarget}
        error={logsError}
        onClear={clearLogs}
        onClose={() => void closeLogs()}
        onCopy={() => void copyLogs()}
        onDownload={() => void downloadLogs()}
        onFollow={resumeLogFollowing}
        onRealtimeToggle={logsStreaming ? () => void pauseLogStreaming() : enableLogStreaming}
        onRefresh={restartLogs}
        onScroll={handleLogOutputScroll}
      />

      <DockerContainerDetailDialog
        busyKey={detailBusyKey}
        content={containerDetail}
        error={detailError}
        loading={detailLoading}
        networks={dockerNetworks}
        networkValue={networkDraft}
        restartPolicyValue={restartPolicyDraft}
        target={detailTarget}
        onChangeNetwork={setNetworkDraft}
        onChangeRestartPolicy={setRestartPolicyDraft}
        onClose={closeContainerDetail}
        onConnectNetwork={(networkId) => void connectContainerNetwork(networkId)}
        onCopyJson={() =>
          containerDetail ? void copyValue(containerDetail.raw_json, t("容器 Inspect JSON", "Container inspect JSON")) : undefined
        }
        onRefresh={() => void loadContainerDetail()}
        onUpdateRestartPolicy={() => void updateContainerRestartPolicy()}
      />

      <DockerImageRunDialog
        draft={imageRunDraft}
        error={imageRunError}
        loadingNetworks={imageRunNetworksLoading}
        networks={imageRunNetworks}
        running={imageRunning}
        target={imageRunTarget}
        onChange={setImageRunDraft}
        onClose={closeImageRunDialog}
        onRefreshNetworks={() => void loadImageRunNetworks()}
        onSubmit={submitImageRun}
      />

      <Dialog.Root
        open={pullDialogOpen}
        onOpenChange={(open) => {
          if (!pulling) {
            setPullDialogOpen(open);
            if (!open) {
              setPullError(null);
            }
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-backdrop" />
          <Dialog.Content className="docker-pull-dialog">
            <Dialog.Title className="docker-dialog-title">{t("拉取镜像", "Pull image")}</Dialog.Title>
            <form className="docker-pull-form" onSubmit={submitPullImage}>
              <label>
                <span>{t("镜像名称", "Image name")}</span>
                <input
                  autoFocus
                  placeholder="nginx:latest"
                  spellCheck={false}
                  value={pullImage}
                  onChange={(event) => setPullImage(event.currentTarget.value)}
                />
              </label>
              {pullError ? <p className="docker-form-error">{pullError}</p> : null}
              <footer className="docker-dialog-actions">
                <Dialog.Close asChild>
                  <button className="secondary-button" type="button" disabled={pulling}>
                    {t("取消", "Cancel")}
                  </button>
                </Dialog.Close>
                <button className="primary-button" type="submit" disabled={pulling}>
                  {pulling ? (
                    <LoaderCircle className="ui-icon spin" aria-hidden="true" />
                  ) : (
                    <Download className="ui-icon" aria-hidden="true" />
                  )}
                  {t("拉取", "Pull")}
                </button>
              </footer>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <ConfirmDialog
        open={Boolean(containerDeleteTarget)}
        title={t("删除容器", "Delete container")}
        description={
          containerDeleteTarget
            ? t("确认删除容器“{0}”吗？运行中的容器需要先停止。", "Delete “{0}”? Stop running containers first.", containerDeleteTarget.name || containerDeleteTarget.id)
            : ""
        }
        confirmLabel={t("删除", "Delete")}
        onConfirm={confirmRemoveContainer}
        onOpenChange={(open) => {
          if (!open) {
            setContainerDeleteTarget(null);
          }
        }}
      />

      <ConfirmDialog
        open={Boolean(imageDeleteTarget)}
        title={t("删除镜像", "Delete image")}
        description={
          imageDeleteTarget
            ? t("确认删除镜像“{0}”吗？被容器占用时 Docker 会拒绝删除。", "Delete “{0}”? Docker rejects deletion while an image is in use.", formatImageReference(imageDeleteTarget))
            : ""
        }
        confirmLabel={t("删除", "Delete")}
        onConfirm={confirmRemoveImage}
        onOpenChange={(open) => {
          if (!open) {
            setImageDeleteTarget(null);
          }
        }}
      />

      <ConfirmDialog
        open={Boolean(engineActionTarget)}
        title={engineActionTarget === "stop" ? t("停止 Docker 服务", "Stop Docker service") : t("重启 Docker 服务", "Restart Docker service")}
        description={
          engineActionTarget === "stop"
            ? t("停止 Docker 服务会影响该主机上的所有容器，确认继续吗？", "Stop Docker? All containers on this host will be affected.")
            : t("重启 Docker 服务可能中断正在运行的容器和网络连接，确认继续吗？", "Restart Docker? Running containers and connections may be interrupted.")
        }
        confirmLabel={engineActionTarget === "stop" ? t("停止", "Stop") : t("重启", "Restart")}
        onConfirm={() => (engineActionTarget ? runEngineAction(engineActionTarget) : undefined)}
        onOpenChange={(open) => {
          if (!open) {
            setEngineActionTarget(null);
          }
        }}
      />

      <ConfirmDialog
        open={restartAfterSave}
        title={t("保存并重启 Docker", "Save and restart Docker")}
        description={t("保存配置后会立即重启 Docker 服务，可能影响该主机上的所有容器。确认继续吗？", "Saving immediately restarts Docker and may affect all containers on this host. Continue?")}
        confirmLabel={t("保存并重启", "Save and restart")}
        onConfirm={() => saveEngineConfig(true)}
        onOpenChange={(open) => setRestartAfterSave(open)}
      />

      <ConfirmDialog
        open={Boolean(scheduledTaskDeleteTarget)}
        title={t("删除定时任务", "Delete job")}
        description={
          scheduledTaskDeleteTarget
            ? t("确认删除定时任务“{0}”吗？远端 crontab 中对应的 mXterm 管理项会被移除。", "Delete “{0}” from the remote crontab?", scheduledTaskDeleteTarget.name)
            : ""
        }
        confirmLabel={t("删除", "Delete")}
        onConfirm={confirmDeleteScheduledTask}
        onOpenChange={(open) => {
          if (!open) {
            setScheduledTaskDeleteTarget(null);
          }
        }}
      />
    </section>
  );
}

function DockerEngineView({
  busyKey,
  config,
  configDraft,
  loading,
  loadingConfig,
  status,
  onAction,
  onChangeConfig,
  onRefresh,
  onRefreshConfig,
  onSave,
  onSaveRestart,
}: {
  busyKey: string | null;
  config: DockerEngineConfigResult | null;
  configDraft: string;
  loading: boolean;
  loadingConfig: boolean;
  status: DockerEngineStatus | null;
  onAction: (action: DockerEngineAction) => void;
  onChangeConfig: (value: string) => void;
  onRefresh: () => void;
  onRefreshConfig: () => void;
  onSave: () => void;
  onSaveRestart: () => void;
}) {
  const configDirty = Boolean(config && config.content !== configDraft);
  const controlDisabled = !status?.can_control_service || Boolean(busyKey);
  const engineStateClass = status ? (status.running ? "running" : "stopped") : "unknown";
  const engineStateLabel = status ? (status.running ? t("引擎运行中", "Running") : t("引擎已停止", "Stopped")) : t("引擎状态未知", "Unknown");
  const engineResourceMetrics: Array<{ icon: LucideIcon; label: string; value: string }> = [
    { icon: Cpu, label: "CPU", value: formatPercent(status?.daemon_cpu_percent) },
    { icon: MemoryStick, label: "RAM", value: formatBytes(status?.daemon_memory_bytes) },
    {
      icon: HardDrive,
      label: "Disk",
      value: formatBytePair(
        status?.docker_disk_used_bytes ?? status?.root_disk_used_bytes,
        status?.root_disk_total_bytes,
      ),
    },
  ];
  const engineResourceSummary = engineResourceMetrics
    .map((metric) => `${metric.label} ${metric.value}`)
    .join(" · ");
  const engineFacts: Array<[string, string | null | undefined]> = [
    [t("Docker 版本", "Docker version"), status?.version],
    [t("API 版本", "API version"), status?.api_version],
    ["Server OS", status?.server_os],
    ["Root Dir", status?.root_dir],
    ["Storage", status?.storage_driver],
    ["Cgroup", status?.cgroup_driver],
    [
      t("容器", "Containers"),
      status?.containers === undefined || status?.containers === null
        ? null
        : `${status.containers.toString()} / ${formatOptionalNumber(
            status.containers_running,
          )} running`,
    ],
    [t("镜像", "Images"), formatOptionalNumber(status?.images)],
    [t("网络", "Network"), formatOptionalNumber(status?.networks)],
    [t("卷", "Volumes"), formatOptionalNumber(status?.volumes)],
  ];

  return (
    <div className="docker-engine-view">
      <section className="docker-engine-profile">
        <span className="docker-engine-brand" aria-hidden="true">
          <DockerBrandIcon className="ui-icon" aria-hidden="true" />
        </span>
        <div className="docker-engine-profile-main">
          <div className="docker-engine-profile-title">
            <strong>Docker Engine</strong>
            <span
              aria-label={engineStateLabel}
              className={`docker-engine-state ${engineStateClass}`}
              title={engineStateLabel}
            >
              <span className={`docker-engine-dot ${engineStateClass}`} aria-hidden="true" />
            </span>
          </div>
        </div>
        <div className="docker-engine-actions">
          <Tooltip label={t("刷新引擎状态", "Refresh engine")}>
            <button
              aria-label={t("刷新引擎状态", "Refresh engine")}
              className="toolbox-icon-button"
              type="button"
              disabled={loading}
              onClick={onRefresh}
            >
              <RefreshCw className={`ui-icon ${loading ? "spin" : ""}`} aria-hidden="true" />
            </button>
          </Tooltip>
          <Tooltip label={t("启动 Docker", "Start Docker")}>
            <button
              aria-label={t("启动 Docker", "Start Docker")}
              className="toolbox-icon-button"
              type="button"
              disabled={controlDisabled || busyKey === "engine:start"}
              onClick={() => onAction("start")}
            >
              <Power className="ui-icon" aria-hidden="true" />
            </button>
          </Tooltip>
          <Tooltip label={t("停止 Docker", "Stop Docker")}>
            <button
              aria-label={t("停止 Docker", "Stop Docker")}
              className="toolbox-icon-button danger"
              type="button"
              disabled={controlDisabled || busyKey === "engine:stop"}
              onClick={() => onAction("stop")}
            >
              <PowerOff className="ui-icon" aria-hidden="true" />
            </button>
          </Tooltip>
          <Tooltip label={t("重启 Docker", "Restart Docker")}>
            <button
              aria-label={t("重启 Docker", "Restart Docker")}
              className="toolbox-icon-button"
              type="button"
              disabled={controlDisabled || busyKey === "engine:restart"}
              onClick={() => onAction("restart")}
            >
              <RotateCw className="ui-icon" aria-hidden="true" />
            </button>
          </Tooltip>
        </div>
        <div className="docker-engine-resource-line" title={engineResourceSummary}>
          {engineResourceMetrics.map(({ icon: Icon, label, value }) => (
            <span className="docker-engine-resource-metric" key={label} title={`${label} ${value}`}>
              <Icon className="ui-icon" aria-hidden="true" />
              <strong>{value}</strong>
            </span>
          ))}
        </div>
      </section>

      <section className="docker-engine-section">
        <header>
          <span>
            <Settings2 className="ui-icon" aria-hidden="true" />
            {t("基础信息", "Overview")}
          </span>
        </header>
        <dl className="docker-engine-facts">
          {engineFacts.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd title={value || undefined}>{value || "-"}</dd>
            </div>
          ))}
        </dl>
        {status?.raw_error ? <p className="docker-engine-warning">{status.raw_error}</p> : null}
      </section>

      <section className="docker-engine-section">
        <header>
          <span>
            <FileJson className="ui-icon" aria-hidden="true" />
            {t("配置文件", "Config file")}
          </span>
          <button
            className="toolbox-mini-button"
            type="button"
            disabled={loadingConfig}
            onClick={onRefreshConfig}
          >
            <RefreshCw className={`ui-icon ${loadingConfig ? "spin" : ""}`} aria-hidden="true" />
            {t("刷新", "Refresh")}
          </button>
        </header>
        <div className="docker-engine-config-toolbar">
          <span
            className="docker-engine-config-path"
            title={config?.path || "/etc/docker/daemon.json"}
          >
            {config?.path || "/etc/docker/daemon.json"}
            {config && !config.exists ? <em>{t("未创建", "Not created")}</em> : null}
          </span>
        </div>
        <textarea
          className="docker-engine-config-editor"
          spellCheck={false}
          value={configDraft}
          onChange={(event) => onChangeConfig(event.currentTarget.value)}
        />
        <div className="docker-engine-config-actions">
          <button
            className="toolbox-mini-button"
            type="button"
            disabled={!configDirty || Boolean(busyKey)}
            onClick={onSave}
          >
            <Save className="ui-icon" aria-hidden="true" />
            {t("保存配置", "Save settings")}
          </button>
          <button
            className="toolbox-mini-button primary"
            type="button"
            disabled={!configDirty || Boolean(busyKey)}
            onClick={onSaveRestart}
          >
            <RotateCw className="ui-icon" aria-hidden="true" />
            {t("保存并重启 Docker", "Save and restart Docker")}
          </button>
        </div>
      </section>
    </div>
  );
}

function DockerBrandIcon({
  className,
  ...props
}: SVGProps<SVGSVGElement>) {
  return (
    <svg className={className} viewBox="0 0 24 24" {...props}>
      <path fill="currentColor" d={siDocker.path} />
    </svg>
  );
}

function ContainerList({
  busyKey,
  containers,
  loading,
  onCopy,
  onInspect,
  onLogs,
  onOpenTerminal,
  onRefresh,
  onRemove,
  onRunAction,
}: {
  busyKey: string | null;
  containers: DockerContainerSummary[];
  loading: boolean;
  onCopy: (container: DockerContainerSummary) => void;
  onInspect: (container: DockerContainerSummary) => void;
  onLogs: (container: DockerContainerSummary) => void;
  onOpenTerminal?: (container: DockerContainerSummary) => void;
  onRefresh: () => void;
  onRemove: (container: DockerContainerSummary) => void;
  onRunAction: (container: DockerContainerSummary, action: DockerContainerAction) => void;
}) {
  const scrollportRef = useRef<HTMLDivElement | null>(null);
  const { scrollTop, viewportHeight } = useVirtualViewport(scrollportRef, dockerRowStep, containers.length);
  const virtualWindow = useMemo(
    () =>
      calculateDockerVirtualWindow({
        itemCount: containers.length,
        scrollTop,
        viewportHeight,
      }),
    [containers.length, scrollTop, viewportHeight],
  );

  const visibleContainers = useMemo(
    () => containers.slice(virtualWindow.startIndex, virtualWindow.endIndexExclusive),
    [containers, virtualWindow.endIndexExclusive, virtualWindow.startIndex],
  );

  if (containers.length === 0) {
    return (
      <ToolboxEmptyState
        icon={Box}
        title={loading ? t("正在读取容器...", "Loading containers…") : t("暂无容器", "No containers")}
        description={loading ? t("正在通过 SSH 执行 docker ps。", "Running docker ps over SSH.") : t("远端 Docker 当前没有容器。", "No containers on this host.")}
      />
    );
  }

  return (
    <div className="docker-list docker-list--containers" aria-label={t("Docker 容器", "Docker containers")}>
      <div
        ref={scrollportRef}
        className="docker-container-scrollport"
      >
        <div
          className="docker-container-window"
          style={{
            paddingTop: `${virtualWindow.topPadding.toString()}px`,
            paddingBottom: `${virtualWindow.bottomPadding.toString()}px`,
          }}
        >
          {visibleContainers.map((container) =>
            renderContainerCard({
              busyKey,
              container,
              onCopy,
              onInspect,
              onLogs,
              onOpenTerminal,
              onRemove,
              onRunAction,
            }),
          )}
        </div>
      </div>
      <button className="toolbox-refresh-row" type="button" onClick={onRefresh}>
        <RefreshCw className={`ui-icon ${loading ? "spin" : ""}`} aria-hidden="true" />
        {t("刷新容器", "Refresh containers")}
      </button>
    </div>
  );
}

function renderContainerCard({
  busyKey,
  container,
  onCopy,
  onInspect,
  onLogs,
  onOpenTerminal,
  onRemove,
  onRunAction,
}: {
  busyKey: string | null;
  container: DockerContainerSummary;
  onCopy: (container: DockerContainerSummary) => void;
  onInspect: (container: DockerContainerSummary) => void;
  onLogs: (container: DockerContainerSummary) => void;
  onOpenTerminal?: (container: DockerContainerSummary) => void;
  onRemove: (container: DockerContainerSummary) => void;
  onRunAction: (container: DockerContainerSummary, action: DockerContainerAction) => void;
}) {
  const running = isContainerRunning(container);
  const state = normalizeState(container.state);
  const detailLine = formatContainerDetailLine(container);
  const detailTitle = formatContainerDetailTitle(container);
  const portsText = formatContainerPorts(container.ports);
  const cardMetaText = portsText || container.status || detailLine || "-";
  const cardTimeText = formatContainerCardTime(container);
  const contextActions: TabContextMenuAction[] = [
    {
      label: t("查看详情", "View details"),
      onSelect: () => onInspect(container),
    },
    {
      label: t("进入终端", "Open terminal"),
      disabled: !running || !onOpenTerminal,
      onSelect: () => onOpenTerminal?.(container),
    },
    {
      label: t("复制名称", "Copy name"),
      onSelect: () => onCopy(container),
    },
    {
      label: t("删除容器", "Delete container"),
      danger: true,
      separatorBefore: true,
      disabled: Boolean(busyKey),
      onSelect: () => onRemove(container),
    },
  ];

  return (
    <TabContextMenu actions={contextActions} key={container.id}>
      <article
        className={`docker-row docker-row--container docker-container-card ${running ? "is-running" : "is-stopped"}`}
        tabIndex={0}
      >
        <div className="docker-container-card-main">
          <div className="docker-container-card-head">
            <span className={`docker-container-state-dot ${state}`} aria-hidden="true" />
            <button
              className="docker-row-name-button"
              type="button"
              title={t("查看容器详情", "Container details")}
              onClick={() => onInspect(container)}
            >
              {container.name || shortDockerId(container.id)}
            </button>
          </div>
          <div className="docker-container-card-image">
            <code title={container.image}>{container.image}</code>
          </div>
          <div className="docker-container-card-foot" title={detailTitle}>
            <span className="docker-container-card-meta">{cardMetaText}</span>
          </div>
        </div>
        <div className="docker-row-actions">
          <Tooltip label={running ? t("停止容器", "Stop container") : t("启动容器", "Start container")}>
            <button
              className="toolbox-icon-button"
              type="button"
              aria-label={running ? t("停止容器", "Stop container") : t("启动容器", "Start container")}
              disabled={busyKey === `${running ? "stop" : "start"}:${container.id}`}
              onClick={() => onRunAction(container, running ? "stop" : "start")}
            >
              {running ? (
                <Square className="ui-icon" aria-hidden="true" />
              ) : (
                <Play className="ui-icon" aria-hidden="true" />
              )}
            </button>
          </Tooltip>
          <Tooltip label={t("重启容器", "Restart container")}>
            <button
              className="toolbox-icon-button"
              type="button"
              aria-label={t("重启容器", "Restart container")}
              disabled={busyKey === `restart:${container.id}`}
              onClick={() => onRunAction(container, "restart")}
            >
              <RotateCw className="ui-icon" aria-hidden="true" />
            </button>
          </Tooltip>
          <Tooltip label={t("查看日志", "View logs")}>
            <button
              className="toolbox-icon-button"
              type="button"
              aria-label={t("查看日志", "View logs")}
              onClick={() => onLogs(container)}
            >
              <ScrollText className="ui-icon" aria-hidden="true" />
            </button>
          </Tooltip>
        </div>
        {cardTimeText ? (
          <span className="docker-container-card-time" title={cardTimeText}>
            {cardTimeText}
          </span>
        ) : null}
      </article>
    </TabContextMenu>
  );
}

function ImageList({
  busyKey,
  images,
  loading,
  onCopy,
  onCopyPullImage,
  onDismissPullTask,
  onPull,
  onRefresh,
  onRemove,
  onRun,
  pullDisabled,
  pullTasks,
}: {
  busyKey: string | null;
  images: DockerImageSummary[];
  loading: boolean;
  onCopy: (image: DockerImageSummary) => void;
  onCopyPullImage: (image: string) => void;
  onDismissPullTask: (pullId: string) => void;
  onPull: () => void;
  onRefresh: () => void;
  onRemove: (image: DockerImageSummary) => void;
  onRun: (image: DockerImageSummary) => void;
  pullDisabled: boolean;
  pullTasks: DockerImagePullTask[];
}) {
  const hasRows = images.length > 0 || pullTasks.length > 0;
  return (
    <div className="docker-image-view">
      <div className="docker-list-head">
        <span>{t("镜像列表", "Image list")}</span>
        <button
          className="toolbox-mini-button primary"
          type="button"
          disabled={pullDisabled}
          onClick={onPull}
        >
          <Download className="ui-icon" aria-hidden="true" />
          {t("拉取", "Pull")}
        </button>
      </div>
      {!hasRows ? (
        <ToolboxEmptyState
          icon={ImageIcon}
          title={loading ? t("正在读取镜像...", "Loading images…") : t("暂无镜像", "No images")}
          description={loading ? t("正在通过 SSH 执行 docker images。", "Running docker images over SSH.") : t("远端 Docker 当前没有镜像。", "No images on this host.")}
        />
      ) : (
        <div className="docker-list docker-list--images" aria-label={t("Docker 镜像", "Docker images")}>
          {pullTasks.map((task) => (
            <article
              className={`docker-row docker-pull-row ${task.status}`}
              key={task.pullId}
            >
              <div className="docker-row-main">
                <span className="docker-row-title">
                  {task.status === "running" ? (
                    <LoaderCircle className="ui-icon spin" aria-hidden="true" />
                  ) : (
                    <Download className="ui-icon" aria-hidden="true" />
                  )}
                  <strong title={task.image}>{task.image}</strong>
                  <em className={`docker-status ${task.status}`}>
                    {formatPullStatus(task.status)}
                  </em>
                </span>
                <div
                  className={`docker-pull-progress ${task.percent === null ? "indeterminate" : ""}`}
                  aria-label={formatPullProgressLabel(task)}
                  title={formatPullProgressLabel(task)}
                >
                  <span style={pullProgressStyle(task.percent)} />
                </div>
                <small title={formatPullProgressLabel(task)}>
                  {task.currentLayer ? `${task.currentLayer} · ${task.message}` : task.message}
                </small>
              </div>
              <div className="docker-row-actions">
                <Tooltip label={t("复制镜像名称", "Copy image name")}>
                  <button
                    className="toolbox-icon-button"
                    type="button"
                    aria-label={t("复制镜像名称", "Copy image name")}
                    onClick={() => onCopyPullImage(task.image)}
                  >
                    <Copy className="ui-icon" aria-hidden="true" />
                  </button>
                </Tooltip>
                {task.status !== "running" ? (
                  <Tooltip label={t("移除拉取记录", "Remove pull record")}>
                    <button
                      className="toolbox-icon-button"
                      type="button"
                      aria-label={t("移除拉取记录", "Remove pull record")}
                      onClick={() => onDismissPullTask(task.pullId)}
                    >
                      <X className="ui-icon" aria-hidden="true" />
                    </button>
                  </Tooltip>
                ) : null}
              </div>
            </article>
          ))}
          {images.map((image) => {
            const imageReference = formatImageReference(image);
            const repository = formatImageRepository(image);
            const tag = formatImageTag(image);
            const createdText = formatImageCreated(image);
            return (
              <article
                className="docker-row docker-row--image docker-image-card"
                key={`${image.id}-${image.repository}-${image.tag}`}
              >
                <div className="docker-image-card-main">
                  <div className="docker-image-card-head">
                    <ImageIcon className="ui-icon" aria-hidden="true" />
                    <strong title={imageReference}>{repository}</strong>
                  </div>
                  <div className="docker-image-card-tag" title={`Tag: ${tag}`}>
                    <span>tag</span>
                    <code>{tag}</code>
                  </div>
                  <div className="docker-image-card-foot">
                    <span className="docker-image-card-size" title={image.size}>
                      {image.size}
                    </span>
                  </div>
                </div>
                <div className="docker-row-actions">
                  <Tooltip label={t("快捷运行", "Quick run")}>
                    <button
                      className="toolbox-icon-button"
                      type="button"
                      aria-label={t("快捷运行", "Quick run")}
                      onClick={() => onRun(image)}
                    >
                      <Play className="ui-icon" aria-hidden="true" />
                    </button>
                  </Tooltip>
                  <Tooltip label={t("复制镜像名称", "Copy image name")}>
                    <button
                      className="toolbox-icon-button"
                      type="button"
                      aria-label={t("复制镜像名称", "Copy image name")}
                      onClick={() => onCopy(image)}
                    >
                      <Copy className="ui-icon" aria-hidden="true" />
                    </button>
                  </Tooltip>
                  <Tooltip label={t("删除镜像", "Delete image")}>
                    <button
                      className="toolbox-icon-button danger"
                      type="button"
                      aria-label={t("删除镜像", "Delete image")}
                      disabled={busyKey === `image-remove:${image.id}`}
                      onClick={() => onRemove(image)}
                    >
                      <Trash2 className="ui-icon" aria-hidden="true" />
                    </button>
                  </Tooltip>
                </div>
                {createdText ? (
                  <span className="docker-image-card-time" title={createdText}>
                    {createdText}
                  </span>
                ) : null}
              </article>
            );
          })}
          <button className="toolbox-refresh-row" type="button" onClick={onRefresh}>
            <RefreshCw className={`ui-icon ${loading ? "spin" : ""}`} aria-hidden="true" />
            {t("刷新镜像", "Refresh images")}
          </button>
        </div>
      )}
    </div>
  );
}

function DockerImageRunDialog({
  draft,
  error,
  loadingNetworks,
  networks,
  running,
  target,
  onChange,
  onClose,
  onRefreshNetworks,
  onSubmit,
}: {
  draft: DockerImageRunDraft;
  error: string | null;
  loadingNetworks: boolean;
  networks: DockerNetworkSummary[];
  running: boolean;
  target: DockerImageSummary | null;
  onChange: (draft: DockerImageRunDraft) => void;
  onClose: () => void;
  onRefreshNetworks: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const networkOptions = [
    { label: t("默认网络", "Default network"), value: dockerRunDefaultNetworkValue },
    ...networks.map((network) => ({
      label: `${network.name}${network.driver ? ` · ${network.driver}` : ""}`,
      value: network.id || network.name,
    })),
  ];
  const networkValue =
    draft.network && networkOptions.some((option) => option.value === draft.network)
      ? draft.network
      : dockerRunDefaultNetworkValue;

  function patchDraft(patch: Partial<DockerImageRunDraft>) {
    onChange({ ...draft, ...patch });
  }

  function updatePort(index: number, patch: Partial<DockerImageRunPort>) {
    patchDraft({
      ports: draft.ports.map((port, currentIndex) =>
        currentIndex === index ? { ...port, ...patch } : port,
      ),
    });
  }

  function updateEnv(index: number, patch: Partial<DockerImageRunKeyValue>) {
    patchDraft({
      env: draft.env.map((item, currentIndex) =>
        currentIndex === index ? { ...item, ...patch } : item,
      ),
    });
  }

  function updateVolume(index: number, patch: Partial<DockerImageRunVolume>) {
    patchDraft({
      volumes: draft.volumes.map((volume, currentIndex) =>
        currentIndex === index ? { ...volume, ...patch } : volume,
      ),
    });
  }

  return (
    <Dialog.Root open={Boolean(target)} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-backdrop" />
        <Dialog.Content className="docker-run-dialog">
          <Dialog.Title className="docker-dialog-title">
            {t("快捷运行", "Quick run")} {target ? formatImageReference(target) : ""}
          </Dialog.Title>
          <form className="docker-run-form" onSubmit={onSubmit}>
            <div className="docker-run-body">
              <section className="docker-run-section">
                <label>
                  <span>{t("容器名称", "Container name")}</span>
                  <input
                    autoFocus
                    placeholder="mx-nginx"
                    spellCheck={false}
                    value={draft.name || ""}
                    onChange={(event) => patchDraft({ name: event.currentTarget.value })}
                  />
                </label>
                <label>
                  <span>Command</span>
                  <input
                    placeholder="nginx -g 'daemon off;'"
                    spellCheck={false}
                    value={draft.command || ""}
                    onChange={(event) => patchDraft({ command: event.currentTarget.value })}
                  />
                </label>
                <label>
                  <span>Entrypoint</span>
                  <input
                    placeholder="/docker-entrypoint.sh"
                    spellCheck={false}
                    value={draft.entrypoint || ""}
                    onChange={(event) => patchDraft({ entrypoint: event.currentTarget.value })}
                  />
                </label>
              </section>

              <section className="docker-run-section docker-run-section--inline">
                <label>
                  <span>Network</span>
                  <DismissableLayerBranch asChild>
                    <div>
                      <AppSelect
                        ariaLabel={t("选择 Docker 网络", "Select network")}
                        className="docker-run-select"
                        disabled={loadingNetworks}
                        options={networkOptions}
                        value={networkValue}
                        onChange={(value) =>
                          patchDraft({
                            network:
                              value === dockerRunDefaultNetworkValue ? null : value,
                          })
                        }
                      />
                    </div>
                  </DismissableLayerBranch>
                </label>
                <label>
                  <span>Restart policy</span>
                  <DismissableLayerBranch asChild>
                    <div>
                      <AppSelect
                        ariaLabel="Restart policy"
                        className="docker-run-select"
                        options={dockerRestartPolicyOptions}
                        value={draft.restart_policy || "no"}
                        onChange={(value) => patchDraft({ restart_policy: value })}
                      />
                    </div>
                  </DismissableLayerBranch>
                </label>
                <label className="docker-run-check">
                  <input
                    type="checkbox"
                    checked={draft.privileged}
                    onChange={(event) => patchDraft({ privileged: event.currentTarget.checked })}
                  />
                  <span>Privileged</span>
                </label>
                <button
                  className="toolbox-mini-button docker-run-refresh-networks"
                  type="button"
                  disabled={loadingNetworks}
                  onClick={onRefreshNetworks}
                >
                  <RefreshCw
                    className={`ui-icon ${loadingNetworks ? "spin" : ""}`}
                    aria-hidden="true"
                  />
                  {t("网络", "Network")}
                </button>
              </section>

              <DockerRunRows
                title={t("端口映射", "Port mapping")}
                columns={[t("主机端口", "Host port"), t("容器端口", "Container port")]}
                onAdd={() =>
                  patchDraft({
                    ports: [...draft.ports, { host_port: "", container_port: "" }],
                  })
                }
              >
                {draft.ports.map((port, index) => (
                  <div className="docker-run-row" key={index.toString()}>
                    <input
                      placeholder="8080"
                      value={port.host_port}
                      onChange={(event) =>
                        updatePort(index, { host_port: event.currentTarget.value })
                      }
                    />
                    <input
                      placeholder="80/tcp"
                      value={port.container_port}
                      onChange={(event) =>
                        updatePort(index, { container_port: event.currentTarget.value })
                      }
                    />
                    <button
                      className="toolbox-icon-button"
                      type="button"
                      aria-label={t("删除端口映射", "Remove port mapping")}
                      onClick={() =>
                        patchDraft({
                          ports: draft.ports.filter((_, currentIndex) => currentIndex !== index),
                        })
                      }
                    >
                      <X className="ui-icon" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </DockerRunRows>

              <DockerRunRows
                title={t("环境变量", "Environment")}
                columns={["Key", "Value"]}
                onAdd={() =>
                  patchDraft({
                    env: [...draft.env, { key: "", value: "" }],
                  })
                }
              >
                {draft.env.map((item, index) => (
                  <div className="docker-run-row" key={index.toString()}>
                    <input
                      placeholder="APP_ENV"
                      value={item.key}
                      onChange={(event) => updateEnv(index, { key: event.currentTarget.value })}
                    />
                    <input
                      placeholder="production"
                      value={item.value}
                      onChange={(event) => updateEnv(index, { value: event.currentTarget.value })}
                    />
                    <button
                      className="toolbox-icon-button"
                      type="button"
                      aria-label={t("删除环境变量", "Remove variable")}
                      onClick={() =>
                        patchDraft({
                          env: draft.env.filter((_, currentIndex) => currentIndex !== index),
                        })
                      }
                    >
                      <X className="ui-icon" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </DockerRunRows>

              <DockerRunRows
                title={t("数据卷", "Volumes")}
                columns={[t("主机路径", "Host path"), t("容器路径", "Container path")]}
                onAdd={() =>
                  patchDraft({
                    volumes: [...draft.volumes, { host_path: "", container_path: "" }],
                  })
                }
              >
                {draft.volumes.map((volume, index) => (
                  <div className="docker-run-row" key={index.toString()}>
                    <input
                      placeholder="/srv/app"
                      value={volume.host_path}
                      onChange={(event) =>
                        updateVolume(index, { host_path: event.currentTarget.value })
                      }
                    />
                    <input
                      placeholder="/app"
                      value={volume.container_path}
                      onChange={(event) =>
                        updateVolume(index, { container_path: event.currentTarget.value })
                      }
                    />
                    <button
                      className="toolbox-icon-button"
                      type="button"
                      aria-label={t("删除数据卷", "Remove volume")}
                      onClick={() =>
                        patchDraft({
                          volumes: draft.volumes.filter(
                            (_, currentIndex) => currentIndex !== index,
                          ),
                        })
                      }
                    >
                      <X className="ui-icon" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </DockerRunRows>

              {error ? <p className="docker-form-error">{error}</p> : null}
            </div>
            <footer className="docker-dialog-actions">
              <button className="secondary-button" type="button" disabled={running} onClick={onClose}>
                {t("取消", "Cancel")}
              </button>
              <button className="primary-button" type="submit" disabled={running}>
                {running ? (
                  <LoaderCircle className="ui-icon spin" aria-hidden="true" />
                ) : (
                  <Play className="ui-icon" aria-hidden="true" />
                )}
                {t("运行容器", "Run container")}
              </button>
            </footer>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function DockerRunRows({
  children,
  columns,
  title,
  onAdd,
}: {
  children: ReactNode;
  columns: [string, string];
  title: string;
  onAdd: () => void;
}) {
  return (
    <section className="docker-run-section docker-run-list-section">
      <header>
        <span>{title}</span>
        <button className="toolbox-mini-button" type="button" onClick={onAdd}>
          <Plus className="ui-icon" aria-hidden="true" />
          {t("添加", "Add")}
        </button>
      </header>
      <div className="docker-run-row docker-run-row-head">
        <span>{columns[0]}</span>
        <span>{columns[1]}</span>
        <span />
      </div>
      {children}
    </section>
  );
}

function DockerContainerDetailDialog({
  busyKey,
  content,
  error,
  loading,
  networks,
  networkValue,
  restartPolicyValue,
  target,
  onChangeNetwork,
  onChangeRestartPolicy,
  onClose,
  onConnectNetwork,
  onCopyJson,
  onRefresh,
  onUpdateRestartPolicy,
}: {
  busyKey: string | null;
  content: DockerContainerDetail | null;
  error: string | null;
  loading: boolean;
  networks: DockerNetworkSummary[];
  networkValue: string;
  restartPolicyValue: DockerRestartPolicyKind;
  target: DockerContainerSummary | null;
  onChangeNetwork: (value: string) => void;
  onChangeRestartPolicy: (value: DockerRestartPolicyKind) => void;
  onClose: () => void;
  onConnectNetwork: (networkId: string) => void;
  onCopyJson: () => void;
  onRefresh: () => void;
  onUpdateRestartPolicy: () => void;
}) {
  const connectedNetworkNames = new Set(content?.networks.map((network) => network.name) || []);
  const networkOptions = networks
    .filter((network) => !connectedNetworkNames.has(network.name))
    .map((network) => ({
      label: `${network.name}${network.driver ? ` · ${network.driver}` : ""}`,
      value: network.id || network.name,
    }));
  const effectiveNetworkValue =
    networkOptions.some((option) => option.value === networkValue)
      ? networkValue
      : networkOptions[0]?.value || "";
  const statusRows: Array<[string, string]> = content
    ? [
        ["ID", content.id],
        ["Name", content.name],
        ["IP address", content.ip_address || "-"],
        ["Status", formatContainerDetailStatus(content)],
        ["Created", formatDockerTimestamp(content.created)],
        ["Start time", formatDockerTimestamp(content.started_at)],
      ]
    : [];
  const detailRows: Array<[string, string]> = content
    ? [
        ["Image", content.image || "-"],
        ["Image ID", content.image_id || "-"],
        ["CMD", content.command.length ? content.command.join(" ") : "-"],
        ["Entrypoint", content.entrypoint.length ? content.entrypoint.join(" ") : "-"],
        ["WorkingDir", content.working_dir || "-"],
        [
          "Restart policy",
          formatRestartPolicy(content.restart_policy.name, content.restart_policy.maximum_retry_count),
        ],
      ]
    : [];

  return (
    <Dialog.Root open={Boolean(target)} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-backdrop" />
        <Dialog.Content className="docker-detail-dialog">
          <header className="docker-detail-head">
            <div className="docker-detail-title">
              <span className="docker-detail-icon">
                <Box className="ui-icon" aria-hidden="true" />
              </span>
              <div>
                <Dialog.Title>
                  {target ? t("{0} 详情", "{0} details", target.name || shortDockerId(target.id)) : t("容器详情", "Container details")}
                </Dialog.Title>
                <span>{content?.image || target?.image || "Docker container"}</span>
              </div>
            </div>
            <div className="docker-detail-actions">
              <Tooltip label={t("刷新详情", "Refresh details")}>
                <button
                  className="toolbox-icon-button"
                  type="button"
                  aria-label={t("刷新详情", "Refresh details")}
                  disabled={loading}
                  onClick={onRefresh}
                >
                  <RefreshCw className={`ui-icon ${loading ? "spin" : ""}`} aria-hidden="true" />
                </button>
              </Tooltip>
              <Tooltip label={t("复制 Inspect JSON", "Copy inspect JSON")}>
                <button
                  className="toolbox-icon-button"
                  type="button"
                  aria-label={t("复制 Inspect JSON", "Copy inspect JSON")}
                  disabled={!content?.raw_json}
                  onClick={onCopyJson}
                >
                  <Copy className="ui-icon" aria-hidden="true" />
                </button>
              </Tooltip>
              <Dialog.Close asChild>
                <button className="toolbox-icon-button" type="button" aria-label={t("关闭详情", "Close details")}>
                  <X className="ui-icon" aria-hidden="true" />
                </button>
              </Dialog.Close>
            </div>
          </header>
          {error ? <div className="docker-detail-error">{error}</div> : null}
          <div className="docker-detail-body">
            {loading && !content ? (
              <ToolboxEmptyState
                icon={LoaderCircle}
                title={t("正在读取详情...", "Loading details…")}
                description={t("正在通过 SSH 执行 docker inspect。", "Running docker inspect over SSH.")}
              />
            ) : content ? (
              <>
                <DockerDetailSection title="Container status" icon={Box}>
                  <DockerDetailRows rows={statusRows} />
                </DockerDetailSection>
                <DockerDetailSection title="Container details" icon={FileJson}>
                  <DockerDetailRows rows={detailRows} />
                </DockerDetailSection>
                <DockerDetailSection title="Port configuration" icon={Network}>
                  <DockerPortTable ports={content.ports} />
                </DockerDetailSection>
                <DockerDetailSection title="Environment" icon={Settings2}>
                  <DockerKeyValueTable emptyLabel={t("没有环境变量。", "No environment variables.")} items={content.env} />
                </DockerDetailSection>
                <DockerDetailSection title="Volumes" icon={HardDrive}>
                  <DockerMountTable mounts={content.mounts} />
                </DockerDetailSection>
                <DockerDetailSection title="Connected networks" icon={Network}>
                  <DockerNetworkTable networks={content.networks} />
                </DockerDetailSection>
                <DockerDetailSection title="Labels" icon={FileJson}>
                  <DockerKeyValueTable emptyLabel={t("没有标签。", "No labels.")} items={content.labels} />
                </DockerDetailSection>
                <DockerDetailSection title="Settings" icon={Settings2}>
                  <div className="docker-detail-settings">
                    <label>
                      <span>Restart policy</span>
                      <DismissableLayerBranch asChild>
                        <div>
                          <AppSelect
                            ariaLabel="Restart policy"
                            className="docker-detail-select"
                            options={dockerRestartPolicyOptions}
                            value={restartPolicyValue}
                            onChange={onChangeRestartPolicy}
                          />
                        </div>
                      </DismissableLayerBranch>
                      <button
                        className="toolbox-mini-button docker-detail-action-button"
                        type="button"
                        disabled={busyKey === "restart-policy" || restartPolicyValue === normalizeRestartPolicyKind(content.restart_policy.name)}
                        onClick={onUpdateRestartPolicy}
                      >
                        {busyKey === "restart-policy" ? (
                          <LoaderCircle className="ui-icon spin" aria-hidden="true" />
                        ) : (
                          <Save className="ui-icon" aria-hidden="true" />
                        )}
                        {t("更新", "Update")}
                      </button>
                    </label>
                    <label>
                      <span>Join network</span>
                      <DismissableLayerBranch asChild>
                        <div>
                          <AppSelect
                            ariaLabel={t("选择 Docker 网络", "Select network")}
                            className="docker-detail-select"
                            disabled={networkOptions.length === 0}
                            options={networkOptions}
                            placeholder={t("没有可加入的网络", "No networks available")}
                            value={effectiveNetworkValue}
                            onChange={onChangeNetwork}
                          />
                        </div>
                      </DismissableLayerBranch>
                      <button
                        className="toolbox-mini-button docker-detail-action-button"
                        type="button"
                        disabled={busyKey === "network-connect" || networkOptions.length === 0}
                        onClick={() => onConnectNetwork(effectiveNetworkValue)}
                      >
                        {busyKey === "network-connect" ? (
                          <LoaderCircle className="ui-icon spin" aria-hidden="true" />
                        ) : (
                          <Network className="ui-icon" aria-hidden="true" />
                        )}
                        {t("加入", "Join")}
                      </button>
                    </label>
                  </div>
                </DockerDetailSection>
              </>
            ) : (
              <ToolboxEmptyState
                icon={Box}
                title={t("未选择容器", "No container selected")}
                description={t("点击容器名称可以查看详情。", "Select a container name to view details.")}
              />
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function DockerDetailSection({
  children,
  icon: Icon,
  title,
}: {
  children: ReactNode;
  icon: LucideIcon;
  title: string;
}) {
  return (
    <section className="docker-detail-section">
      <h3>
        <Icon className="ui-icon" aria-hidden="true" />
        {title}
      </h3>
      {children}
    </section>
  );
}

function DockerDetailRows({ rows }: { rows: Array<[string, string]> }) {
  return (
    <dl className="docker-detail-rows">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd title={value}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function DockerPortTable({ ports }: { ports: DockerContainerDetail["ports"] }) {
  if (ports.length === 0) {
    return <p className="docker-detail-empty">{t("没有端口映射。", "No port mappings.")}</p>;
  }
  return (
    <div className="docker-detail-table">
      <div className="docker-detail-table-head">
        <span>Container</span>
        <span>Host</span>
      </div>
      {ports.map((port, index) => (
        <div key={`${port.private_port}-${index.toString()}`}>
          <code>{port.private_port}</code>
          <span>{formatPortBinding(port)}</span>
        </div>
      ))}
    </div>
  );
}

function DockerKeyValueTable({
  emptyLabel,
  items,
}: {
  emptyLabel: string;
  items: DockerContainerDetail["env"];
}) {
  if (items.length === 0) {
    return <p className="docker-detail-empty">{emptyLabel}</p>;
  }
  return (
    <div className="docker-detail-table docker-detail-table--key-value">
      {items.map((item) => (
        <div key={item.key}>
          <code>{item.key}</code>
          <span title={item.sensitive ? t("敏感值已脱敏", "Sensitive values hidden") : item.value}>{item.value}</span>
        </div>
      ))}
    </div>
  );
}

function DockerMountTable({ mounts }: { mounts: DockerContainerDetail["mounts"] }) {
  if (mounts.length === 0) {
    return <p className="docker-detail-empty">{t("没有卷挂载。", "No mounted volumes.")}</p>;
  }
  return (
    <div className="docker-detail-table docker-detail-table--mounts">
      <div className="docker-detail-table-head">
        <span>Host / volume</span>
        <span>Path in container</span>
        <span>Mode</span>
      </div>
      {mounts.map((mount) => (
        <div key={`${mount.destination}-${mount.source || mount.name || ""}`}>
          <span title={mount.source || mount.name || "-"}>{mount.source || mount.name || "-"}</span>
          <code title={mount.destination}>{mount.destination}</code>
          <span>{mount.rw ? "RW" : "RO"}</span>
        </div>
      ))}
    </div>
  );
}

function DockerNetworkTable({
  networks,
}: {
  networks: DockerContainerDetail["networks"];
}) {
  if (networks.length === 0) {
    return <p className="docker-detail-empty">{t("没有连接网络。", "No connected networks.")}</p>;
  }
  return (
    <div className="docker-detail-table docker-detail-table--networks">
      <div className="docker-detail-table-head">
        <span>Network</span>
        <span>IP Address</span>
        <span>Gateway</span>
        <span>MAC Address</span>
      </div>
      {networks.map((network) => (
        <div key={network.name}>
          <code>{network.name}</code>
          <span>{network.ip_address || "-"}</span>
          <span>{network.gateway || "-"}</span>
          <span>{network.mac_address || "-"}</span>
        </div>
      ))}
    </div>
  );
}

function DockerLogsDialog({
  content,
  error,
  following,
  loading,
  outputRef,
  paused,
  streaming,
  target,
  onClear,
  onClose,
  onCopy,
  onDownload,
  onFollow,
  onRealtimeToggle,
  onRefresh,
  onScroll,
}: {
  content: string;
  error: string | null;
  following: boolean;
  loading: boolean;
  outputRef: RefObject<HTMLPreElement | null>;
  paused: boolean;
  streaming: boolean;
  target: DockerContainerSummary | null;
  onClear: () => void;
  onClose: () => void;
  onCopy: () => void;
  onDownload: () => void;
  onFollow: () => void;
  onRealtimeToggle: () => void;
  onRefresh: () => void;
  onScroll: () => void;
}) {
  const statusLabel = loading ? t("连接中", "Connecting") : streaming ? t("实时", "Live") : paused ? t("已暂停", "Paused") : t("已结束", "Finished");
  const displayContent = loading && !content ? t("正在连接日志流...", "Connecting to logs…") : content || t("没有日志输出。", "No log output.");

  return (
    <Dialog.Root open={Boolean(target)} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-backdrop" />
        <Dialog.Content className="docker-logs-dialog">
          <header className="docker-logs-head">
            <div className="docker-logs-title">
              <Dialog.Title>
                {target ? t("{0} 日志", "{0} logs", target.name || shortDockerId(target.id)) : t("容器日志", "Container logs")}
              </Dialog.Title>
              <span
                className={`docker-log-state ${streaming ? "streaming" : paused ? "paused" : ""}`}
              >
                {statusLabel}
              </span>
            </div>
            <div className="docker-logs-actions">
              <Tooltip label={t("重连日志流", "Reconnect logs")}>
                <button
                  className="toolbox-icon-button"
                  type="button"
                  aria-label={t("重连日志流", "Reconnect logs")}
                  disabled={loading}
                  onClick={onRefresh}
                >
                  <ListRestart className={`ui-icon ${loading ? "spin" : ""}`} aria-hidden="true" />
                </button>
              </Tooltip>
              <Tooltip label={t("复制日志", "Copy logs")}>
                <button
                  className="toolbox-icon-button"
                  type="button"
                  aria-label={t("复制日志", "Copy logs")}
                  disabled={!content.trim()}
                  onClick={onCopy}
                >
                  <Copy className="ui-icon" aria-hidden="true" />
                </button>
              </Tooltip>
              <Tooltip label={t("下载日志", "Download logs")}>
                <button
                  className="toolbox-icon-button"
                  type="button"
                  aria-label={t("下载日志", "Download logs")}
                  disabled={!content.trim()}
                  onClick={onDownload}
                >
                  <Download className="ui-icon" aria-hidden="true" />
                </button>
              </Tooltip>
              <Tooltip label={t("清空显示", "Clear view")}>
                <button
                  className="toolbox-icon-button"
                  type="button"
                  aria-label={t("清空显示", "Clear view")}
                  disabled={!content && !error}
                  onClick={onClear}
                >
                  <Eraser className="ui-icon" aria-hidden="true" />
                </button>
              </Tooltip>
              <Dialog.Close asChild>
                <button className="toolbox-icon-button" type="button" aria-label={t("关闭日志", "Close logs")}>
                  <X className="ui-icon" aria-hidden="true" />
                </button>
              </Dialog.Close>
            </div>
          </header>
          <div className="docker-logs-toolbar">
            {error ? <p className="docker-form-error">{error}</p> : <span />}
            <div className="docker-log-toolbar-actions">
              <button
                className={`docker-log-live ${streaming ? "active" : "paused"}`}
                type="button"
                aria-pressed={streaming}
                disabled={loading}
                onClick={onRealtimeToggle}
              >
                {streaming ? (
                  <Pause className="ui-icon" aria-hidden="true" />
                ) : (
                  <Play className="ui-icon" aria-hidden="true" />
                )}
                {streaming ? t("暂停实时", "Pause streaming") : t("启用实时", "Start streaming")}
              </button>
              <button
                className={`docker-log-follow ${following ? "active" : "paused"}`}
                type="button"
                aria-pressed={following}
                onClick={onFollow}
              >
                <ArrowDownToLine className="ui-icon" aria-hidden="true" />
                {following ? t("跟随尾部", "Follow logs") : t("恢复跟随", "Resume following")}
              </button>
            </div>
          </div>
          <pre
            className={`docker-log-output ${following ? "is-following" : ""}`}
            ref={outputRef}
            onScroll={onScroll}
          >
            {displayContent}
          </pre>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function ScheduledTasksView({
  busyKey,
  connection,
  draft,
  error,
  loading,
  notice,
  tasks,
  onCancelEdit,
  onChangeDraft,
  onDelete,
  onEdit,
  onNew,
  onRefresh,
  onRunNow,
  onSubmit,
  onToggle,
}: {
  busyKey: string | null;
  connection: ConnectionProfile | null;
  draft: ScheduledTaskInput | null;
  error: string | null;
  loading: boolean;
  notice: string | null;
  tasks: ScheduledTaskSummary[];
  onCancelEdit: () => void;
  onChangeDraft: (patch: Partial<ScheduledTaskInput>) => void;
  onDelete: (task: ScheduledTaskSummary) => void;
  onEdit: (task: ScheduledTaskSummary) => void;
  onNew: () => void;
  onRefresh: () => void;
  onRunNow: (task: ScheduledTaskSummary) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onToggle: (task: ScheduledTaskSummary) => void;
}) {
  const enabledCount = tasks.filter((task) => task.enabled).length;
  const saving = busyKey === "save";

  if (!connection) {
    return (
      <div className="scheduled-tasks">
        <ToolboxEmptyState
          icon={Timer}
          title={t("暂无 SSH 会话", "No SSH session")}
          description={t("打开或切换到一个 SSH 会话后，可以维护远端当前用户的定时任务。", "Open an SSH session to manage cron jobs for the remote user.")}
        />
      </div>
    );
  }

  return (
    <div className="scheduled-tasks">
      <header className="docker-tool-summary scheduled-task-summary">
        <div>
          <strong>{t("定时任务", "Cron jobs")}</strong>
          <span>
            {tasks.length > 0
              ? t("共 {0} 个 · 启用 {1} 个", "{0} total · {1} enabled", tasks.length.toString(), enabledCount.toString())
              : t("当前主机暂无 mXterm 定时任务", "No MXterm jobs on this host")}
          </span>
        </div>
        <div className="scheduled-task-summary-actions">
          <Tooltip label={t("刷新定时任务", "Refresh jobs")}>
            <button
              className="toolbox-icon-button"
              type="button"
              aria-label={t("刷新定时任务", "Refresh jobs")}
              disabled={loading}
              onClick={onRefresh}
            >
              <RefreshCw className={`ui-icon ${loading ? "spin" : ""}`} aria-hidden="true" />
            </button>
          </Tooltip>
          <button
            className="toolbox-mini-button primary"
            type="button"
            disabled={saving}
            onClick={onNew}
          >
            <Plus className="ui-icon" aria-hidden="true" />
            {t("新增", "New")}
          </button>
        </div>
      </header>

      {error ? <div className="docker-inline-error">{error}</div> : null}
      {notice ? <div className="docker-inline-notice">{notice}</div> : null}

      {draft ? (
        <form className="scheduled-task-form" onSubmit={onSubmit}>
          <header>
            <strong>{draft.id ? t("编辑任务", "Edit job") : t("新增任务", "Add job")}</strong>
            <button
              className="toolbox-icon-button"
              type="button"
              aria-label={t("取消编辑定时任务", "Cancel editing")}
              disabled={saving}
              onClick={onCancelEdit}
            >
              <X className="ui-icon" aria-hidden="true" />
            </button>
          </header>
          <div className="scheduled-task-form-grid">
            <label>
              <span>{t("名称", "Name")}</span>
              <input
                value={draft.name}
                onChange={(event) => onChangeDraft({ name: event.currentTarget.value })}
                placeholder={t("每日巡检", "Daily check")}
                disabled={saving}
              />
            </label>
            <label>
              <span>Cron</span>
              <input
                value={draft.cron}
                onChange={(event) => onChangeDraft({ cron: event.currentTarget.value })}
                placeholder="0 9 * * *"
                disabled={saving}
                spellCheck={false}
              />
            </label>
            <label className="scheduled-task-command-field">
              <span>{t("命令", "Commands")}</span>
              <textarea
                value={draft.command}
                onChange={(event) => onChangeDraft({ command: event.currentTarget.value })}
                placeholder="df -h && uptime"
                disabled={saving}
                spellCheck={false}
                rows={3}
              />
            </label>
          </div>
          <footer>
            <label className="scheduled-task-enabled-check">
              <input
                type="checkbox"
                checked={draft.enabled}
                disabled={saving}
                onChange={(event) => onChangeDraft({ enabled: event.currentTarget.checked })}
              />
              <span>{t("启用任务", "Enable job")}</span>
            </label>
            <div className="scheduled-task-form-actions">
              <button
                className="toolbox-mini-button"
                type="button"
                disabled={saving}
                onClick={onCancelEdit}
              >
                {t("取消", "Cancel")}
              </button>
              <button className="toolbox-mini-button primary" type="submit" disabled={saving}>
                {saving ? (
                  <LoaderCircle className="ui-icon spin" aria-hidden="true" />
                ) : (
                  <Save className="ui-icon" aria-hidden="true" />
                )}
                {t("保存", "Save")}
              </button>
            </div>
          </footer>
        </form>
      ) : null}

      <div className="scheduled-task-list">
        {loading && tasks.length === 0 ? (
          <ToolboxEmptyState
            icon={LoaderCircle}
            title={t("正在读取定时任务", "Loading jobs")}
            description={t("正在读取远端当前用户 crontab 中的 mXterm 管理项。", "Reading MXterm entries in the remote user's crontab.")}
          />
        ) : tasks.length === 0 ? (
          <div className="scheduled-task-empty">
            <ToolboxEmptyState
              icon={Timer}
              title={t("暂无定时任务", "No jobs")}
              description={t("创建后会写入远端当前用户 crontab，mXterm 关闭后仍会执行。", "Jobs run from the remote crontab even when MXterm is closed.")}
            />
            <button className="toolbox-mini-button primary" type="button" onClick={onNew}>
              <Plus className="ui-icon" aria-hidden="true" />
              {t("新增任务", "Add job")}
            </button>
          </div>
        ) : (
          tasks.map((task) => (
            <ScheduledTaskRow
              busyKey={busyKey}
              key={task.id}
              task={task}
              onDelete={onDelete}
              onEdit={onEdit}
              onRunNow={onRunNow}
              onToggle={onToggle}
            />
          ))
        )}
      </div>
    </div>
  );
}

function ScheduledTaskRow({
  busyKey,
  task,
  onDelete,
  onEdit,
  onRunNow,
  onToggle,
}: {
  busyKey: string | null;
  task: ScheduledTaskSummary;
  onDelete: (task: ScheduledTaskSummary) => void;
  onEdit: (task: ScheduledTaskSummary) => void;
  onRunNow: (task: ScheduledTaskSummary) => void;
  onToggle: (task: ScheduledTaskSummary) => void;
}) {
  const running = busyKey === `run:${task.id}`;
  const toggling = busyKey === `toggle:${task.id}`;
  const deleting = busyKey === `delete:${task.id}`;
  const busy = Boolean(busyKey);
  const lastRun = task.last_run || null;

  return (
    <article className={`scheduled-task-row ${task.enabled ? "enabled" : "disabled"}`}>
      <div className="scheduled-task-main">
        <div className="scheduled-task-title">
          <span className={`scheduled-task-dot ${task.enabled ? "enabled" : "disabled"}`} />
          <strong title={task.name}>{task.name}</strong>
          <span className={`scheduled-task-state ${task.enabled ? "enabled" : "disabled"}`}>
            {task.enabled ? t("已启用", "Enabled") : t("已停用", "Disabled")}
          </span>
        </div>
        <div className="scheduled-task-meta">
          <code title={task.cron}>{task.cron}</code>
          <span title={formatScheduledTimestamp(task.updated_at)}>
            {t("更新", "Update")} {formatScheduledTimestamp(task.updated_at)}
          </span>
        </div>
        <code className="scheduled-task-command" title={task.command}>
          {task.command}
        </code>
        <div className="scheduled-task-last-run">
          {lastRun ? (
            <>
              <span className={`scheduled-task-run-state ${normalizeScheduledRunStatus(lastRun.status)}`}>
                {formatScheduledRunStatus(lastRun.status)}
              </span>
              <span>{formatScheduledTimestamp(lastRun.started_at)}</span>
              <code title={lastRun.output_preview || undefined}>
                {lastRun.output_preview || t("无输出", "No output")}
              </code>
            </>
          ) : (
            <span>{t("暂无执行记录", "No runs yet")}</span>
          )}
        </div>
      </div>
      <div className="scheduled-task-actions">
        <Tooltip label={t("手动执行", "Run now")}>
          <button
            className="toolbox-icon-button"
            type="button"
            aria-label={t("手动执行 {0}", "Run {0}", task.name)}
            disabled={busy}
            onClick={() => onRunNow(task)}
          >
            {running ? (
              <LoaderCircle className="ui-icon spin" aria-hidden="true" />
            ) : (
              <Play className="ui-icon" aria-hidden="true" />
            )}
          </button>
        </Tooltip>
        <Tooltip label={task.enabled ? t("停用任务", "Disable job") : t("启用任务", "Enable job")}>
          <button
            className="toolbox-icon-button"
            type="button"
            aria-label={`${task.enabled ? t("停用", "Disable") : t("启用", "Enabled")} ${task.name}`}
            disabled={busy}
            onClick={() => onToggle(task)}
          >
            {toggling ? (
              <LoaderCircle className="ui-icon spin" aria-hidden="true" />
            ) : task.enabled ? (
              <Pause className="ui-icon" aria-hidden="true" />
            ) : (
              <Power className="ui-icon" aria-hidden="true" />
            )}
          </button>
        </Tooltip>
        <Tooltip label={t("编辑任务", "Edit job")}>
          <button
            className="toolbox-icon-button"
            type="button"
            aria-label={t("编辑 {0}", "Edit {0}", task.name)}
            disabled={busy}
            onClick={() => onEdit(task)}
          >
            <Pencil className="ui-icon" aria-hidden="true" />
          </button>
        </Tooltip>
        <Tooltip label={t("删除任务", "Delete job")}>
          <button
            className="toolbox-icon-button danger"
            type="button"
            aria-label={t("删除 {0}", "Delete {0}", task.name)}
            disabled={busy}
            onClick={() => onDelete(task)}
          >
            {deleting ? (
              <LoaderCircle className="ui-icon spin" aria-hidden="true" />
            ) : (
              <Trash2 className="ui-icon" aria-hidden="true" />
            )}
          </button>
        </Tooltip>
      </div>
    </article>
  );
}

function ToolboxEmptyState({
  description,
  icon: Icon,
  title,
}: {
  description: string;
  icon: LucideIcon;
  title: string;
}) {
  return (
    <div className="toolbox-empty">
      <Icon className="ui-icon" aria-hidden="true" />
      <strong>{title}</strong>
      <span>{description}</span>
    </div>
  );
}

function NetworkDiagnosticsView({
  connection,
  error,
  kind,
  onChangeKind,
  onChangePort,
  onChangeTarget,
  onCopyOutput,
  onReset,
  onRun,
  port,
  result,
  running,
  target,
}: {
  connection: ConnectionProfile | null;
  error: string | null;
  kind: NetworkDiagnosticKind;
  onChangeKind: (kind: NetworkDiagnosticKind) => void;
  onChangePort: (value: string) => void;
  onChangeTarget: (value: string) => void;
  onCopyOutput: () => void;
  onReset: () => void;
  onRun: (event: FormEvent<HTMLFormElement>) => void;
  port: string;
  result: NetworkDiagnosticResult | null;
  running: boolean;
  target: string;
}) {
  const selectedOption = networkDiagnosticOptions.find((option) => option.value === kind);
  const SelectedIcon = selectedOption?.icon || Network;

  if (!connection) {
    return (
      <div className="network-diagnostics">
        <ToolboxEmptyState
          icon={Network}
          title={t("暂无 SSH 会话", "No SSH session")}
          description={t("打开或切换到一个 SSH 会话后，可以从远端主机视角执行网络诊断。", "Open an SSH session to run diagnostics from the remote host.")}
        />
      </div>
    );
  }

  return (
    <div className="network-diagnostics">
      <header className="docker-tool-summary network-diagnostics-summary">
        <div>
          <strong>{t("网络诊断", "Diagnostics")}</strong>
          <span>{connection.name} {t("· 从当前 SSH 主机执行", "· From current SSH host")}</span>
        </div>
        <SelectedIcon className="ui-icon" aria-hidden="true" />
      </header>

      <form className="network-diagnostic-form" onSubmit={onRun}>
        <div className="network-diagnostic-kind-grid" aria-label={t("诊断类型", "Test type")}>
          {networkDiagnosticOptions.map((option) => {
            const Icon = option.icon;
            return (
              <button
                className={kind === option.value ? "active" : ""}
                key={option.value}
                type="button"
                onClick={() => onChangeKind(option.value)}
              >
                <Icon className="ui-icon" aria-hidden="true" />
                {option.label}
              </button>
            );
          })}
        </div>

        <label className="network-diagnostic-field">
          <span>{kind === "http" ? t("URL / 域名", "URL / domain") : t("目标主机", "Host")}</span>
          <input
            value={target}
            onChange={(event) => onChangeTarget(event.target.value)}
            placeholder={networkDiagnosticPlaceholder(kind)}
            spellCheck={false}
          />
        </label>

        {kind === "tcp" ? (
          <label className="network-diagnostic-field">
            <span>{t("TCP 端口", "TCP port")}</span>
            <input
              inputMode="numeric"
              min={1}
              max={65535}
              type="number"
              value={port}
              onChange={(event) => onChangePort(event.target.value)}
              placeholder="443"
            />
          </label>
        ) : null}

        {error ? <div className="docker-inline-error">{error}</div> : null}

        <div className="network-diagnostic-actions">
          <button
            className="toolbox-mini-button primary"
            type="submit"
            disabled={running}
          >
            {running ? (
              <LoaderCircle className="ui-icon spin" aria-hidden="true" />
            ) : (
              <Play className="ui-icon" aria-hidden="true" />
            )}
            {running ? t("运行中", "Running") : t("运行诊断", "Run test")}
          </button>
          <button
            className="toolbox-mini-button"
            type="button"
            disabled={running}
            onClick={onReset}
          >
            <Eraser className="ui-icon" aria-hidden="true" />
            {t("重置", "Reset")}
          </button>
        </div>
      </form>

      <NetworkDiagnosticResultView result={result} onCopyOutput={onCopyOutput} />
    </div>
  );
}

function NetworkDiagnosticResultView({
  onCopyOutput,
  result,
}: {
  onCopyOutput: () => void;
  result: NetworkDiagnosticResult | null;
}) {
  if (!result) {
    return (
      <ToolboxEmptyState
        icon={RadioTower}
        title={t("等待诊断", "Ready to test")}
        description={t("选择类型并输入目标后运行，结果会显示摘要和原始输出。", "Select a test and enter a target to see the summary and raw output.")}
      />
    );
  }

  const stdout = result.stdout.trim();
  const stderr = result.stderr.trim();

  return (
    <section className="network-diagnostic-result">
      <header className="network-diagnostic-result-head">
        <div>
          <span className={`network-diagnostic-status ${result.ok ? "success" : "failed"}`}>
            {result.ok ? t("成功", "Success") : t("失败", "Failed")}
          </span>
          <strong>{networkDiagnosticLabel(result.kind)}</strong>
        </div>
        <button
          className="toolbox-icon-button"
          type="button"
          aria-label={t("复制诊断输出", "Copy output")}
          onClick={onCopyOutput}
        >
          <Copy className="ui-icon" aria-hidden="true" />
        </button>
      </header>

      <div className="network-diagnostic-facts">
        <div>
          <span>{t("目标", "Targets")}</span>
          <code>{result.target}</code>
        </div>
        <div>
          <span>{t("耗时", "Duration")}</span>
          <code>{result.duration_ms.toString()} ms</code>
        </div>
        <div>
          <span>{t("退出码", "Exit code")}</span>
          <code>{result.exit_status ?? "-"}</code>
        </div>
        <div>
          <span>{t("命令", "Commands")}</span>
          <code>{result.command_label}</code>
        </div>
      </div>

      <p className="network-diagnostic-summary">{result.summary}</p>

      <div className="network-diagnostic-output-grid">
        <NetworkDiagnosticOutputBlock title="stdout" content={stdout} />
        <NetworkDiagnosticOutputBlock title="stderr" content={stderr} />
      </div>
    </section>
  );
}

function NetworkDiagnosticOutputBlock({
  content,
  title,
}: {
  content: string;
  title: string;
}) {
  return (
    <div className="network-diagnostic-output-block">
      <span>{title}</span>
      <pre>{content || "-"}</pre>
    </div>
  );
}

function isContainerRunning(container: DockerContainerSummary) {
  return normalizeState(container.state) === "running";
}

function normalizeState(state: string) {
  return state.trim().toLowerCase() || "unknown";
}

function shortDockerId(id: string) {
  return id.replace(/^sha256:/, "").slice(0, 12) || id;
}

function formatContainerDetailLine(container: DockerContainerSummary) {
  const parts = [container.status, formatContainerPorts(container.ports)].filter(Boolean);
  return parts.join(" · ");
}

function formatContainerDetailTitle(container: DockerContainerSummary) {
  const parts = [
    container.status,
    container.ports || "",
    formatContainerCardTime(container),
  ].filter(Boolean);
  return parts.join(" · ");
}

function formatContainerCardTime(container: DockerContainerSummary) {
  return container.running_for || container.created_at || "";
}

function formatContainerPorts(ports: string | null | undefined) {
  if (!ports) {
    return "";
  }
  const summaries = ports
    .split(",")
    .map((part) => formatContainerPortSegment(part))
    .filter(Boolean);
  const uniqueSummaries = Array.from(new Set(summaries));
  if (uniqueSummaries.length === 0) {
    return "";
  }
  if (uniqueSummaries.length <= 2) {
    return uniqueSummaries.join(", ");
  }
  return `${uniqueSummaries.slice(0, 2).join(", ")} +${(uniqueSummaries.length - 2).toString()}`;
}

function formatContainerPortSegment(segment: string) {
  const text = segment.trim();
  if (!text) {
    return "";
  }
  const mapping = text.match(/(?:(?:0\.0\.0\.0|\[?:::\]?|\*)\s*:)?(\d+)->(\d+\/[a-z]+)/i);
  if (mapping) {
    return `${mapping[1]}->${mapping[2]}`;
  }
  return text
    .replace(/^0\.0\.0\.0:/, "")
    .replace(/^\[?:::\]?:/, "")
    .replace(/^\*:/, "");
}

function formatImageReference(image: DockerImageSummary) {
  const repository = image.repository && image.repository !== "<none>" ? image.repository : "";
  const tag = image.tag && image.tag !== "<none>" ? image.tag : "";
  if (repository && tag) {
    return `${repository}:${tag}`;
  }
  return repository || shortDockerId(image.id);
}

function formatImageRepository(image: DockerImageSummary) {
  return image.repository && image.repository !== "<none>"
    ? image.repository
    : shortDockerId(image.id);
}

function formatImageTag(image: DockerImageSummary) {
  return image.tag && image.tag !== "<none>" ? image.tag : "untagged";
}

function formatImageCreated(image: DockerImageSummary) {
  return image.created_since || image.created_at || "";
}

function createImageRunDraft(image: string): DockerImageRunDraft {
  return {
    image,
    name: image ? defaultContainerNameForImage(image) : "",
    command: "",
    entrypoint: "",
    network: dockerRunDefaultNetworkValue,
    restart_policy: "no",
    privileged: false,
    ports: [],
    env: [],
    volumes: [],
  };
}

function defaultContainerNameForImage(image: string) {
  const base = image
    .replace(/^sha256:/, "")
    .split(/[/:@]/)
    .find((part) => part.trim().length > 0);
  const normalized = (base || "container")
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 42);
  return `${normalized || "container"}-quick`;
}

function preferredDockerRunNetwork(networks: DockerNetworkSummary[]) {
  const bridge = networks.find((network) => network.name === "bridge");
  const first = bridge || networks[0];
  return first ? first.id || first.name : dockerRunDefaultNetworkValue;
}

function networkDiagnosticLabel(kind: NetworkDiagnosticKind) {
  return networkDiagnosticOptions.find((option) => option.value === kind)?.label || kind;
}

function networkDiagnosticPlaceholder(kind: NetworkDiagnosticKind) {
  switch (kind) {
    case "ping":
      return "example.com / 10.0.0.1";
    case "tcp":
      return "api.example.com / 10.0.0.10";
    case "dns":
      return "example.com";
    case "trace":
      return "example.com / 8.8.8.8";
    case "http":
      return "https://example.com/health";
    default:
      return "example.com";
  }
}

function formatNetworkDiagnosticOutput(result: NetworkDiagnosticResult | null) {
  if (!result) {
    return "";
  }
  const parts = [
    `${networkDiagnosticLabel(result.kind)} ${result.ok ? "success" : "failed"}`,
    `target: ${result.target}`,
    `duration_ms: ${result.duration_ms.toString()}`,
    `exit_status: ${result.exit_status ?? "-"}`,
    "",
    "stdout:",
    result.stdout.trim() || "-",
    "",
    "stderr:",
    result.stderr.trim() || "-",
  ];
  return parts.join("\n");
}

function createPreviewNetworkDiagnosticResult(request: {
  kind: NetworkDiagnosticKind;
  target: string;
  port?: number | null;
}): NetworkDiagnosticResult {
  const target =
    request.kind === "http" && !/^https?:\/\//i.test(request.target)
      ? `https://${request.target}`
      : request.target;
  const stdoutByKind: Record<NetworkDiagnosticKind, string> = {
    ping: `PING ${target} (${target}) 56(84) bytes of data.\n64 bytes from ${target}: icmp_seq=1 ttl=56 time=18.4 ms\n64 bytes from ${target}: icmp_seq=2 ttl=56 time=18.1 ms\n\n--- ${target} ping statistics ---\n2 packets transmitted, 2 received, 0% packet loss`,
    tcp: `Connection to ${target} ${String(request.port || 443)} port [tcp/https] succeeded!`,
    dns: `93.184.216.34\n2606:2800:220:1:248:1893:25c8:1946`,
    trace: ` 1?: [LOCALHOST]                      pmtu 1500\n 1:  gateway.local                         1.221ms\n 2:  edge.example.net                     12.884ms\n 3:  ${target}                            18.402ms reached`,
    http: `HTTP/2 200\nserver: preview\ncontent-type: text/html; charset=utf-8`,
  };
  return {
    kind: request.kind,
    target,
    command_label: request.kind,
    ok: true,
    exit_status: 0,
    duration_ms: 42,
    summary: t("预览诊断完成。", "Preview complete."),
    stdout: stdoutByKind[request.kind],
    stderr: "",
  };
}

function normalizeImageRunDraft(draft: DockerImageRunDraft): DockerImageRunRequest | string {
  const image = draft.image.trim();
  if (!image) {
    return t("请选择镜像。", "Select an image.");
  }
  const ports = normalizeImageRunPairs(
    draft.ports,
    "host_port",
    "container_port",
    t("请补全端口映射。", "Complete the port mapping."),
  );
  if (typeof ports === "string") {
    return ports;
  }
  const env = normalizeImageRunPairs(draft.env, "key", "value", t("请补全环境变量。", "Complete the environment variables."));
  if (typeof env === "string") {
    return env;
  }
  if (env.some((item) => item.key.includes("="))) {
    return t("环境变量名不能包含等号。", "Variable names cannot contain an equals sign.");
  }
  const volumes = normalizeImageRunPairs(
    draft.volumes,
    "host_path",
    "container_path",
    t("请补全数据卷路径。", "Complete the volume paths."),
  );
  if (typeof volumes === "string") {
    return volumes;
  }

  return {
    image,
    name: normalizeOptionalString(draft.name),
    command: normalizeOptionalString(draft.command),
    entrypoint: normalizeOptionalString(draft.entrypoint),
    network:
      draft.network && draft.network !== dockerRunDefaultNetworkValue
        ? draft.network.trim()
        : null,
    restart_policy: draft.restart_policy || "no",
    privileged: draft.privileged,
    ports,
    env,
    volumes,
  };
}

function normalizeImageRunPairs<T, K1 extends keyof T, K2 extends keyof T>(
  items: T[],
  leftKey: K1,
  rightKey: K2,
  errorMessage: string,
): T[] | string {
  const result: T[] = [];
  for (const item of items) {
    const left = String(item[leftKey] ?? "").trim();
    const right = String(item[rightKey] ?? "").trim();
    if (!left && !right) {
      continue;
    }
    if (!left || !right) {
      return errorMessage;
    }
    result.push({
      ...item,
      [leftKey]: left,
      [rightKey]: right,
    } as T);
  }
  return result;
}

function normalizeOptionalString(value: string | null | undefined) {
  const trimmed = value?.trim() || "";
  return trimmed ? trimmed : null;
}

function createDockerPullId() {
  return `pull-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function createDockerLogStreamId(containerId: string) {
  return `logs-${shortDockerId(containerId)}-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;
}

function dockerLogFileName(container: DockerContainerSummary) {
  const targetName = sanitizeLocalFileName(container.name || shortDockerId(container.id));
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  return `${targetName}-${timestamp}.log`;
}

function sanitizeLocalFileName(value: string) {
  const name = Array.from(value)
    .map((character) => (character.charCodeAt(0) < 32 ? "_" : character))
    .join("")
    .trim()
    .replace(/[<>:"/\\|?*]/g, "_")
    .replace(/[ .]+$/g, "");
  return name || "docker-container";
}

function downloadBrowserTextFile(fileName: string, content: string) {
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function stripAnsiControlCodes(content: string) {
  const escape = String.fromCharCode(27);
  const bell = String.fromCharCode(7);
  return content
    .replace(new RegExp(`${escape}\\[[0-?]*[ -/]*[@-~]`, "g"), "")
    .replace(new RegExp(`${escape}\\][^${bell}]*(?:${bell}|${escape}\\\\)`, "g"), "")
    .replace(new RegExp(`${escape}[PX^_].*?${escape}\\\\`, "g"), "");
}

function trimDockerLogContent(content: string) {
  const maxLogChars = 400_000;
  if (content.length <= maxLogChars) {
    return content;
  }
  return content.slice(content.length - maxLogChars);
}

function normalizeRestartPolicyKind(value: string | null | undefined): DockerRestartPolicyKind {
  if (
    value === "always" ||
    value === "unless-stopped" ||
    value === "on-failure" ||
    value === "no"
  ) {
    return value;
  }
  return "no";
}

function formatRestartPolicy(name: string, maximumRetryCount?: number | null) {
  if (name === "on-failure" && maximumRetryCount) {
    return `${name} (${maximumRetryCount.toString()})`;
  }
  return name || "no";
}

function formatDockerTimestamp(value: string | null | undefined) {
  if (!value) {
    return "-";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleString(getLanguage());
}

function formatContainerDetailStatus(detail: DockerContainerDetail) {
  return `${detail.running ? "Running" : "Stopped"} · ${detail.status || "unknown"}`;
}

function formatPortBinding(port: DockerContainerDetail["ports"][number]) {
  if (!port.host_port) {
    return "-";
  }
  return `${port.host_ip || "0.0.0.0"}:${port.host_port}`;
}

function formatPullStatus(status: DockerImagePullStatus) {
  const labels: Record<DockerImagePullStatus, string> = {
    failed: t("失败", "Failed"),
    running: t("拉取中", "Pulling"),
    success: t("完成", "Done"),
  };
  return labels[status];
}

function formatPullProgressLabel(task: DockerImagePullTask) {
  const percent = task.percent === null ? "" : ` ${task.percent.toString()}%`;
  return `${formatPullStatus(task.status)}${percent} · ${task.message}`;
}

function pullProgressStyle(percent: number | null): CSSProperties | undefined {
  if (percent === null) {
    return undefined;
  }
  return { width: `${percent.toString()}%` };
}

function formatDockerError(error: unknown) {
  if (typeof error === "object" && error !== null && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}

function upsertScheduledTask(
  tasks: ScheduledTaskSummary[],
  task: ScheduledTaskSummary,
): ScheduledTaskSummary[] {
  const existingIndex = tasks.findIndex((item) => item.id === task.id);
  if (existingIndex === -1) {
    return [task, ...tasks];
  }
  return tasks.map((item, index) => (index === existingIndex ? task : item));
}

function normalizeScheduledRunStatus(
  status: string | null | undefined,
): "success" | "failed" | "running" | "unknown" {
  const value = (status || "unknown").trim().toLowerCase();
  if (value === "success" || value === "failed" || value === "running") {
    return value;
  }
  return "unknown";
}

function formatScheduledRunStatus(status: string | null | undefined) {
  const value = normalizeScheduledRunStatus(status);
  const labels: Record<"success" | "failed" | "running" | "unknown", string> = {
    failed: t("失败", "Failed"),
    running: t("运行中", "Running"),
    success: t("成功", "Success"),
    unknown: t("未知", "Unknown"),
  };
  return labels[value];
}

function formatScheduledTimestamp(value: string | null | undefined) {
  if (!value) {
    return "-";
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return "-";
  }
  if (/^\d+$/.test(trimmed)) {
    const millis = Number(trimmed) * 1000;
    if (Number.isFinite(millis)) {
      return new Date(millis).toLocaleString(getLanguage());
    }
  }
  const parsed = Date.parse(trimmed);
  if (Number.isFinite(parsed)) {
    return new Date(parsed).toLocaleString(getLanguage());
  }
  return trimmed;
}

function formatOptionalNumber(value: number | null | undefined) {
  return value === null || value === undefined ? "-" : value.toString();
}

function formatPercent(value: number | null | undefined) {
  return value === null || value === undefined ? "-" : `${value.toFixed(2)}%`;
}

function formatBytes(value: number | null | undefined) {
  if (value === null || value === undefined) {
    return "-";
  }
  const units = ["B", "KB", "MB", "GB", "TB"];
  let nextValue = value;
  let unitIndex = 0;
  while (nextValue >= 1024 && unitIndex < units.length - 1) {
    nextValue /= 1024;
    unitIndex += 1;
  }
  const digits = unitIndex === 0 || nextValue >= 100 ? 0 : 2;
  return `${nextValue.toFixed(digits)} ${units[unitIndex]}`;
}

function formatBytePair(used: number | null | undefined, total: number | null | undefined) {
  if (used === null || used === undefined || total === null || total === undefined) {
    return `${formatBytes(used)} / ${formatBytes(total)}`;
  }
  const units = ["B", "KB", "MB", "GB", "TB"];
  let unitIndex = 0;
  let nextTotal = total;
  while (nextTotal >= 1024 && unitIndex < units.length - 1) {
    nextTotal /= 1024;
    unitIndex += 1;
  }
  const divisor = 1024 ** unitIndex;
  const nextUsed = used / divisor;
  const digits = unitIndex === 0 || nextTotal >= 100 ? 0 : 2;
  return `${nextUsed.toFixed(digits)} / ${nextTotal.toFixed(digits)} ${units[unitIndex]}`;
}

function previewTimestamp() {
  return Math.floor(Date.now() / 1000).toString();
}

function previewScheduledTasks(): ScheduledTaskSummary[] {
  return [
    {
      id: "preview-health-check",
      name: t("每日巡检", "Daily check"),
      cron: "0 9 * * *",
      command: "uptime && df -h /",
      enabled: true,
      updated_at: previewTimestamp(),
      last_run: {
        started_at: new Date(Date.now() - 36 * 60 * 60 * 1000).toISOString(),
        exit_code: 0,
        status: "success",
        output_preview: "load average: 0.12, 0.08, 0.05\n/dev/sda1  41% /",
      },
    },
    {
      id: "preview-cleanup",
      name: t("清理临时目录", "Clean temporary folder"),
      cron: "@daily",
      command: "find /tmp -maxdepth 1 -name 'mxterm-*' -mtime +3 -delete",
      enabled: false,
      updated_at: previewTimestamp(),
      last_run: null,
    },
  ];
}

function previewSaveScheduledTask(
  tasks: ScheduledTaskSummary[],
  draft: ScheduledTaskInput,
): ScheduledTaskSummary {
  const id =
    draft.id?.trim() ||
    `preview-task-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const existing = tasks.find((task) => task.id === id);
  return {
    id,
    name: draft.name,
    cron: draft.cron,
    command: draft.command,
    enabled: draft.enabled,
    updated_at: previewTimestamp(),
    last_run: existing?.last_run || null,
  };
}

function previewRunScheduledTask(task: ScheduledTaskSummary) {
  return {
    ok: true,
    message: t("定时任务已手动执行。", "Job started manually."),
    output: `preview: ${task.command}`,
  };
}

function previewDockerContainers(): DockerContainerSummary[] {
  return [
    {
      id: "d9b100f2f6364d21a0a3",
      name: "mxterm-nginx",
      image: "nginx:latest",
      command: "nginx -g 'daemon off;'",
      created_at: "2026-06-23 08:30:00 +0800 CST",
      running_for: "2 hours ago",
      ports: "0.0.0.0:8080->80/tcp",
      state: "running",
      status: "Up 2 hours",
    },
    {
      id: "a07b12f9be994e88be31",
      name: "redis-cache",
      image: "redis:7",
      command: "redis-server",
      created_at: "2026-06-22 21:10:00 +0800 CST",
      running_for: "12 hours ago",
      ports: "6379/tcp",
      state: "exited",
      status: "Exited (0) 1 hour ago",
    },
  ];
}

function previewDockerImages(): DockerImageSummary[] {
  return [
    {
      id: "sha256:4f67c83422ec7a8f",
      repository: "nginx",
      tag: "latest",
      digest: null,
      created_at: null,
      created_since: "2 weeks ago",
      size: "192MB",
    },
    {
      id: "sha256:183c7b2e4f1f9c2d",
      repository: "redis",
      tag: "7",
      digest: null,
      created_at: null,
      created_since: "3 weeks ago",
      size: "117MB",
    },
  ];
}

function previewDockerEngineStatus(): DockerEngineStatus {
  return {
    api_version: "1.45",
    can_control_service: true,
    cgroup_driver: "systemd",
    containers: 11,
    containers_running: 10,
    daemon_cpu_percent: 0,
    daemon_memory_bytes: 3.76 * 1024 * 1024 * 1024,
    docker_disk_used_bytes: 58.91 * 1024 * 1024 * 1024,
    images: 159,
    installed: true,
    networks: 8,
    raw_error: null,
    root_dir: "/var/lib/docker",
    root_disk_total_bytes: 1006.85 * 1024 * 1024 * 1024,
    root_disk_used_bytes: 58.91 * 1024 * 1024 * 1024,
    running: true,
    server_os: "Ubuntu 22.04",
    service_status: "active",
    storage_driver: "overlay2",
    version: "26.1.4",
    volumes: 23,
  };
}

function previewDockerEngineConfig(): DockerEngineConfigResult {
  return {
    content: `${JSON.stringify(
      {
        "log-driver": "json-file",
        "log-opts": {
          "max-file": "3",
          "max-size": "100m",
        },
        "registry-mirrors": [],
      },
      null,
      2,
    )}\n`,
    exists: true,
    path: "/etc/docker/daemon.json",
  };
}

function previewDockerEngineAction(action: DockerEngineAction) {
  const messages: Record<DockerEngineAction, string> = {
    restart: t("Docker 服务已重启。", "Docker restarted."),
    start: t("Docker 服务已启动。", "Docker started."),
    stop: t("Docker 服务已停止。", "Docker stopped."),
  };
  return {
    ok: true,
    message: messages[action],
    output: null,
  };
}

function previewDockerActionResult(action: DockerContainerAction) {
  const messages: Record<DockerContainerAction, string> = {
    remove: t("容器已删除。", "Container deleted."),
    restart: t("容器已重启。", "Container restarted."),
    start: t("容器已启动。", "Container started."),
    stop: t("容器已停止。", "Container stopped."),
  };
  return {
    ok: true,
    message: messages[action],
    output: null,
  };
}

async function previewDockerPullTask(
  pullId: string,
  connectionId: string,
  image: string,
  applyProgress: (event: DockerImagePullProgressEvent) => void,
) {
  const steps: Array<Pick<DockerImagePullProgressEvent, "message" | "percent" | "current_layer">> =
    [
      { message: `${image}: Pulling from preview`, percent: null, current_layer: null },
      { message: "Downloading 12.4MB/48MB", percent: 26, current_layer: "7c2f8a9d3b1e" },
      { message: "Downloading 35.7MB/48MB", percent: 74, current_layer: "7c2f8a9d3b1e" },
      { message: "Download complete", percent: 100, current_layer: "7c2f8a9d3b1e" },
    ];
  for (const step of steps) {
    await delay(180);
    applyProgress({
      connection_id: connectionId,
      current_layer: step.current_layer,
      image,
      message: step.message,
      percent: step.percent,
      pull_id: pullId,
      status: "running",
    });
  }
  await delay(180);
  applyProgress({
    connection_id: connectionId,
    current_layer: null,
    image,
    message: t("镜像拉取完成。", "Image pulled."),
    percent: 100,
    pull_id: pullId,
    status: "success",
  });
  return { ok: true, message: t("镜像拉取完成。", "Image pulled."), output: null };
}

function delay(ms: number) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function previewDockerLogs(container: DockerContainerSummary): DockerLogsResult {
  return {
    container_id: container.id,
    tail: 120,
    content: [
      `${container.name}: listening on 0.0.0.0`,
      `${container.name}: health check passed`,
      `${container.name}: request completed in 18ms`,
    ].join("\n"),
  };
}

function previewDockerContainerDetail(container: DockerContainerSummary): DockerContainerDetail {
  const now = new Date().toISOString();
  return {
    id: container.id,
    name: container.name || shortDockerId(container.id),
    image: container.image,
    image_id: "sha256:51d7f7f8d3a0d0f4e3b2a1c9e8f7d6c5b4a392817263544536271809aabbccdd",
    created: container.created_at || now,
    started_at: isContainerRunning(container) ? now : null,
    finished_at: isContainerRunning(container) ? null : now,
    status: container.status,
    running: isContainerRunning(container),
    ip_address: "10.0.0.4",
    command: container.command ? [container.command] : ["/bin/sh", "-c", "sleep infinity"],
    entrypoint: [],
    working_dir: "/app",
    restart_policy: {
      name: "unless-stopped",
      maximum_retry_count: 0,
    },
    ports: [
      {
        private_port: "80/tcp",
        host_ip: "0.0.0.0",
        host_port: "8080",
      },
    ],
    env: [
      { key: "PATH", value: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin", sensitive: false },
      { key: "APP_TOKEN", value: "******", sensitive: true },
    ],
    mounts: [
      {
        kind: "bind",
        source: "/opt/app/data",
        destination: "/app/data",
        name: null,
        driver: null,
        rw: true,
      },
    ],
    networks: [
      {
        name: "bridge",
        ip_address: "10.0.0.4",
        gateway: "10.0.0.1",
        mac_address: "02:42:ac:11:00:04",
      },
    ],
    labels: [{ key: "com.docker.compose.project", value: "preview", sensitive: false }],
    raw_json: JSON.stringify({ Id: container.id, Name: container.name, Image: container.image }, null, 2),
  };
}

function previewDockerNetworks(): DockerNetworkSummary[] {
  return [
    { id: "bridge", name: "bridge", driver: "bridge", scope: "local" },
    { id: "app_net", name: "app_net", driver: "bridge", scope: "local" },
  ];
}
