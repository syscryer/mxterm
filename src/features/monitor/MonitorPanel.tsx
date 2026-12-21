import { t, getLanguage } from "../../shared/i18n/language";
import {
  Activity,
  AlertTriangle,
  CircleStop,
  Cpu,
  Database,
  Download,
  Filter,
  Gauge,
  Gpu,
  HardDrive,
  HardDriveDownload,
  HardDriveUpload,
  Info,
  List,
  MemoryStick,
  Network,
  RefreshCw,
  Search,
  Server,
  ShieldAlert,
  Thermometer,
  Upload,
  Zap,
  type LucideIcon,
} from "lucide-react";
import {
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

import type { ConnectionProfile } from "../connections/connectionTypes";
import { ConfirmDialog } from "../../shared/ui/ConfirmDialog";
import { Tooltip } from "../../shared/ui/Tooltip";
import type {
  MonitorSourceError,
  RemoteCpuSummary,
  RemoteDiskSummary,
  RemoteGpuDevice,
  RemoteMemorySummary,
  RemoteMonitorSnapshot,
  RemoteNetworkSummary,
  RemoteProcessSignal,
  RemoteProcessSummary,
} from "./monitorTypes";
import {
  useRemoteMonitor,
  type MonitorPanelView,
} from "./useRemoteMonitor";
import {
  formatCoreShape,
  formatCpuTopologyBadge,
  formatLogicalCpuCount,
} from "./monitorFormatters";
import "./monitor.css";

interface MonitorPanelProps {
  active: boolean;
  connection: ConnectionProfile | null;
}

interface ProcessActionTarget {
  command: string;
  pid: number;
  signal: RemoteProcessSignal;
}

const pendingMetricValue = "—";

const monitorViews: Array<{
  icon: LucideIcon;
  label: string;
  value: MonitorPanelView;
}> = [
  { icon: Activity, get label() { return t("状态", "Status"); }, value: "status" },
  { icon: Server, get label() { return t("硬件", "Hardware"); }, value: "hardware" },
  { icon: Network, get label() { return t("网络", "Network"); }, value: "network" },
  { icon: List, get label() { return t("进程", "Processes"); }, value: "processes" },
];

export function MonitorPanel({ active, connection }: MonitorPanelProps) {
  const [view, setView] = useState<MonitorPanelView>("status");
  const [diskExpanded, setDiskExpanded] = useState(false);
  const [processQuery, setProcessQuery] = useState("");
  const [busyOnly, setBusyOnly] = useState(true);
  const [selectedProcessPid, setSelectedProcessPid] = useState<number | null>(null);
  const [pendingProcessAction, setPendingProcessAction] =
    useState<ProcessActionTarget | null>(null);
  const [processErrors, setProcessErrors] = useState<Record<number, string>>({});
  const {
    error,
    history,
    loading,
    refresh,
    refreshing,
    signalProcess,
    snapshot,
  } = useRemoteMonitor({
    active,
    connectionId: connection?.id || null,
    view,
  });
  const hostName = snapshot?.host.hostname || connection?.name || t("监控", "Monitor");
  const hostMeta = hostMetaText(snapshot);
  const selectedProcess = selectedProcessPid
    ? snapshot?.processes.items.find((item) => item.pid === selectedProcessPid) || null
    : null;

  return (
    <section className="monitor-shell" aria-label={t("远程监控", "Remote monitor")}>
      <header className="monitor-host">
        <div className="monitor-host-main">
          <div className="monitor-host-title-row">
            <strong className="monitor-host-name">{hostName}</strong>
            <span className="monitor-status-pill">
              <span className="monitor-status-dot" />
              {connection ? t("采集中", "Collecting") : t("待连接", "Waiting to connect")}
            </span>
          </div>
          <div className="monitor-host-meta-row">
            <span>{hostMeta}</span>
            <span>{snapshot ? formatUptime(snapshot.host.uptime_seconds) : t("等待快照", "Waiting for snapshot")}</span>
          </div>
        </div>
        <div className="monitor-host-actions">
          <Tooltip label={t("刷新监控", "Refresh monitor")}>
            <button
              className="monitor-icon-action"
              type="button"
              aria-label={t("刷新监控", "Refresh monitor")}
              disabled={!connection || refreshing}
              onClick={() => void refresh()}
            >
              <RefreshCw className={`ui-icon ${refreshing ? "spin" : ""}`} aria-hidden="true" />
            </button>
          </Tooltip>
        </div>
      </header>

      <nav className="monitor-view-switcher" aria-label={t("监控视图", "Monitor view")}>
        {monitorViews.map((item) => {
          const Icon = item.icon;
          return (
            <button
              className={`monitor-view-tab ${view === item.value ? "active" : ""}`}
              key={item.value}
              type="button"
              aria-current={view === item.value ? "page" : undefined}
              onClick={() => setView(item.value)}
            >
              <Icon className="ui-icon" aria-hidden="true" />
              {item.label}
            </button>
          );
        })}
      </nav>

      <div className="monitor-scroll">
        {!connection ? (
          <MonitorEmptyState title={t("打开一个 SSH 会话后显示监控数据。", "Open an SSH session to view metrics.")} />
        ) : error ? (
          <MonitorInlineAlert message={error} onRetry={() => void refresh()} />
        ) : null}

        {connection && !snapshot && !error ? (
          <MonitorEmptyState title={loading ? t("正在读取监控快照...", "Reading snapshot…") : t("等待下一次监控快照。", "Waiting for next snapshot.")} />
        ) : null}

        {snapshot ? (
          <>
            {view === "status" ? (
              <MonitorStatusView
                diskExpanded={diskExpanded}
                history={history}
                snapshot={snapshot}
                onDiskExpandedChange={setDiskExpanded}
              />
            ) : null}
            {view === "hardware" ? <MonitorHardwareView snapshot={snapshot} /> : null}
            {view === "network" ? (
              <MonitorNetworkView history={history} network={snapshot.network} />
            ) : null}
            {view === "processes" ? (
              <MonitorProcessView
                busyOnly={busyOnly}
                processErrors={processErrors}
                query={processQuery}
                selectedProcess={selectedProcess}
                snapshot={snapshot}
                onBusyOnlyChange={setBusyOnly}
                onProcessQueryChange={setProcessQuery}
                onProcessSelect={setSelectedProcessPid}
                onProcessSignal={(process, signal) =>
                  setPendingProcessAction({
                    command: process.command,
                    pid: process.pid,
                    signal,
                  })
                }
                onRefresh={() => void refresh()}
              />
            ) : null}
          </>
        ) : null}
      </div>

      <ConfirmDialog
        confirmLabel={processConfirmLabel(pendingProcessAction?.signal)}
        description={processConfirmDescription(pendingProcessAction)}
        open={Boolean(pendingProcessAction)}
        title={t("确认进程操作", "Confirm process action")}
        onOpenChange={(open) => {
          if (!open) {
            setPendingProcessAction(null);
          }
        }}
        onConfirm={async () => {
          if (!pendingProcessAction) {
            return;
          }
          try {
            await signalProcess(pendingProcessAction.pid, pendingProcessAction.signal);
            setProcessErrors((current) => {
              const next = { ...current };
              delete next[pendingProcessAction.pid];
              return next;
            });
            await refresh({ silent: true });
          } catch (nextError) {
            setProcessErrors((current) => ({
              ...current,
              [pendingProcessAction.pid]: formatError(nextError),
            }));
          } finally {
            setPendingProcessAction(null);
          }
        }}
      />
    </section>
  );
}

function MonitorStatusView({
  diskExpanded,
  history,
  snapshot,
  onDiskExpandedChange,
}: {
  diskExpanded: boolean;
  history: RemoteMonitorSnapshot[];
  snapshot: RemoteMonitorSnapshot;
  onDiskExpandedChange: (expanded: boolean) => void;
}) {
  return (
    <>
      <CpuCard cpu={snapshot.cpu} />
      {snapshot.gpus.length > 0 ? <GpuCard gpus={snapshot.gpus} /> : null}
      <MemoryCard memory={snapshot.memory} />
      <DiskCard
        diskExpanded={diskExpanded}
        disks={snapshot.disks}
        onDiskExpandedChange={onDiskExpandedChange}
      />
      <NetworkCard history={history} network={snapshot.network} />
      <MonitorCard
        badge={formatTime(snapshot.collected_at_ms)}
        icon={<Activity className="ui-icon" aria-hidden="true" />}
        title={t("采集状态", "Collection status")}
      >
        <div className="monitor-activity-list">
          <MonitorActivityRow
            icon={<Server className="ui-icon" aria-hidden="true" />}
            title={t("主机快照", "Host snapshot")}
            detail={`${snapshot.host.hostname || t("远程主机", "Remote host")} · ${formatUptime(snapshot.host.uptime_seconds)}`}
          />
          <MonitorActivityRow
            icon={<Gauge className="ui-icon" aria-hidden="true" />}
            title={t("负载", "Load")}
            detail={formatLoadAvg(snapshot.cpu.load_avg)}
          />
          <MonitorActivityRow
            icon={<AlertTriangle className="ui-icon" aria-hidden="true" />}
            title={t("采集警告", "Collection warnings")}
            detail={sourceErrorCount(snapshot) > 0 ? t("{0} 项", "{0} items", sourceErrorCount(snapshot).toString()) : t("无", "None")}
            tone={sourceErrorCount(snapshot) > 0 ? "warn" : undefined}
          />
        </div>
      </MonitorCard>
    </>
  );
}

function CpuCard({ cpu }: { cpu: RemoteCpuSummary }) {
  const logicalCount = cpu.logical_cores || cpu.cores.length || 0;

  return (
    <MonitorCard
      badge={formatCpuTopologyBadge(cpu)}
      errors={cpu.errors}
      icon={<Cpu className="ui-icon" aria-hidden="true" />}
      title="CPU"
    >
      <p className="monitor-component-model">{cpu.model || t("CPU 型号未识别", "Unknown CPU")}</p>
      <div className="monitor-metric-grid">
        <MetricTile
          icon={<Gauge className="ui-icon" aria-hidden="true" />}
          label={t("占用", "Usage")}
          status={pendingStatus(cpu.usage_percent)}
          value={formatPercent(cpu.usage_percent, 1)}
          sub={formatLoadAvg(cpu.load_avg)}
        />
        <MetricTile
          icon={<Zap className="ui-icon" aria-hidden="true" />}
          label={t("当前频率", "Current speed")}
          status={pendingPositiveStatus(cpu.current_frequency_mhz, t("未获取", "Unavailable"))}
          value={formatFrequency(cpu.current_frequency_mhz)}
          sub={t("基准 {0} · 最大 {1}", "Base {0} · Max {1}", formatFrequency(cpu.base_frequency_mhz), formatFrequency(cpu.max_frequency_mhz))}
        />
        {cpu.temperature_celsius != null ? (
          <MetricTile
            icon={<Thermometer className="ui-icon" aria-hidden="true" />}
            label={t("温度", "Temperature")}
            value={`${cpu.temperature_celsius.toFixed(1)}°C`}
            sub={t("传感器可读", "Sensor available")}
          />
        ) : null}
      </div>
      <div className="monitor-core-list-head">
        <span>{t("逻辑线程", "Threads")}</span>
        <span>{logicalCount ? t("{0} 实时占用", "{0} live usage", formatLogicalCpuCount(cpu)) : t("实时占用", "Live usage")}</span>
      </div>
      <div className="monitor-core-list-scroll">
        <div className="monitor-core-list">
          {cpu.cores.map((core) => {
            const status = pendingStatus(core.usage_percent);
            return (
              <div className="monitor-core-row" key={core.id}>
                <span>{core.label || `Core ${core.id.toString()}`}</span>
                <ProgressBar value={core.usage_percent} />
                <strong className={status ? "is-pending" : ""} title={status}>
                  {formatPercent(core.usage_percent, 1)}
                </strong>
              </div>
            );
          })}
        </div>
      </div>
    </MonitorCard>
  );
}

function GpuCard({ gpus }: { gpus: RemoteGpuDevice[] }) {
  return (
    <MonitorCard
      badge={gpus.length === 1 ? t("1 张卡", "1 card") : t("{0} 张卡", "{0} cards", gpus.length.toString())}
      icon={<Gpu className="ui-icon" aria-hidden="true" />}
      title="GPU"
    >
      <div className="monitor-device-list">
        {gpus.map((gpu) => {
          const memoryPercent = percentOf(gpu.memory_used_bytes, gpu.memory_total_bytes);
          return (
            <article className="monitor-device-row" key={`${gpu.index.toString()}-${gpu.name}`}>
              <div className="monitor-device-head">
                <strong>GPU {gpu.index.toString()}</strong>
                <span>{formatPercent(gpu.usage_percent, 0)}</span>
              </div>
              <p>{gpu.name}</p>
              <ProgressBar value={gpu.usage_percent} />
              <div className="monitor-device-meta">
                <span>{t("显存", "VRAM")} {formatBytePair(gpu.memory_used_bytes, gpu.memory_total_bytes)}</span>
                {memoryPercent != null ? <span>{memoryPercent.toFixed(0)}%</span> : null}
                {gpu.temperature_celsius != null ? (
                  <span>{gpu.temperature_celsius.toFixed(0)}°C</span>
                ) : null}
                {gpu.power_watts != null ? <span>{gpu.power_watts.toFixed(0)} W</span> : null}
              </div>
              <SourceErrors errors={gpu.errors} />
            </article>
          );
        })}
      </div>
    </MonitorCard>
  );
}

function MemoryCard({ memory }: { memory: RemoteMemorySummary }) {
  const usedPercent = percentOf(memory.used_bytes, memory.total_bytes) || 0;

  return (
    <MonitorCard
      errors={memory.errors}
      icon={<MemoryStick className="ui-icon" aria-hidden="true" />}
      title={t("内存", "Memory")}
    >
      <div className="monitor-donut-wrap monitor-memory-usage">
        <Donut percent={usedPercent} label={`${usedPercent.toFixed(0)}%`} />
        <div className="monitor-legend">
          <LegendRow label={t("已占用", "Used")} value={formatBytes(memory.used_bytes)} color="var(--mx-primary)" />
          <LegendRow label={t("可用", "Available")} value={formatBytes(memory.available_bytes)} color="#16a34a" />
          <LegendRow label={t("缓存/缓冲", "Cache / buffers")} value={formatBytes(memory.cached_bytes)} color="#d97706" />
        </div>
      </div>
      <div className="monitor-memory-facts">
        <MemoryFactRow label={t("总内存", "Total memory")} value={formatBytes(memory.total_bytes)} />
        <MemoryFactRow
          label="Swap"
          value={formatBytePair(memory.swap_used_bytes, memory.swap_total_bytes)}
        />
      </div>
    </MonitorCard>
  );
}

function DiskCard({
  diskExpanded,
  disks,
  onDiskExpandedChange,
}: {
  diskExpanded: boolean;
  disks: RemoteDiskSummary;
  onDiskExpandedChange: (expanded: boolean) => void;
}) {
  const summary = summarizeDisks(disks);
  const visibleMounts = diskExpanded ? disks.mounts : disks.mounts.slice(0, 3);
  const hiddenCount = Math.max(0, disks.mounts.length - visibleMounts.length);

  return (
    <MonitorCard
      badge={t("{0} 挂载点", "{0} mount", disks.mounts.length.toString())}
      errors={disks.errors}
      icon={<Database className="ui-icon" aria-hidden="true" />}
      title={t("磁盘", "Drives")}
    >
      <div className="monitor-disk-summary">
        <div className="monitor-disk-total">
          <strong>{formatBytePair(summary.used, summary.total)}</strong>
          <span>{formatPercent(percentOf(summary.used, summary.total), 0)} {t("已使用", "Used")}</span>
        </div>
        <span className="monitor-disk-count">{disks.devices.length.toString()} {t("个存储设备", " drives")}</span>
      </div>
      <div className="monitor-io-grid">
        <MetricTile
          icon={<HardDriveDownload className="ui-icon" aria-hidden="true" />}
          label={t("读取", "Read")}
          status={pendingStatus(summary.read)}
          value={formatByteRate(summary.read)}
        />
        <MetricTile
          icon={<HardDriveUpload className="ui-icon" aria-hidden="true" />}
          label={t("写入", "Write")}
          status={pendingStatus(summary.write)}
          value={formatByteRate(summary.write)}
        />
      </div>
      <div className="monitor-disk-list">
        {visibleMounts.map((mount) => (
          <article className="monitor-disk-row" key={`${mount.filesystem}:${mount.mount_point}`}>
            <div className="monitor-disk-head">
              <span className="monitor-disk-mount">
                <HardDrive className="ui-icon" aria-hidden="true" />
                <span>{mount.mount_point}</span>
              </span>
              <small>{formatPercent(mount.usage_percent, 0)}</small>
            </div>
            <ProgressBar value={mount.usage_percent} />
            <div className="monitor-disk-meta">
              <span>{mount.filesystem}</span>
              <span>{formatBytePair(mount.used_bytes, mount.total_bytes)}</span>
            </div>
          </article>
        ))}
      </div>
      {hiddenCount > 0 || diskExpanded ? (
        <button
          className="monitor-section-foot-button"
          type="button"
          aria-expanded={diskExpanded}
          onClick={() => onDiskExpandedChange(!diskExpanded)}
        >
          {diskExpanded ? t("收起更多磁盘", "Show fewer disks") : t("展开 {0} 个更多磁盘", "Show {0} more disks", hiddenCount.toString())}
        </button>
      ) : null}
    </MonitorCard>
  );
}

function NetworkCard({
  history,
  network,
}: {
  history: RemoteMonitorSnapshot[];
  network: RemoteNetworkSummary;
}) {
  const primary = network.primary;
  const traffic = primaryTraffic(network);

  return (
    <MonitorCard
      errors={network.errors}
      icon={<Network className="ui-icon" aria-hidden="true" />}
      title={t("网络", "Network")}
    >
      <NetworkIdentity network={network} />
      <div className="monitor-io-grid">
        <MetricTile
          icon={<Download className="ui-icon" aria-hidden="true" />}
          label={t("下行", "Down")}
          status={pendingStatus(traffic?.rx_bytes_per_sec)}
          value={formatByteRate(traffic?.rx_bytes_per_sec)}
          sub={traffic?.rx_total_bytes != null ? `Total ${formatBytes(traffic.rx_total_bytes)}` : undefined}
        />
        <MetricTile
          icon={<Upload className="ui-icon" aria-hidden="true" />}
          label={t("上行", "Up")}
          status={pendingStatus(traffic?.tx_bytes_per_sec)}
          value={formatByteRate(traffic?.tx_bytes_per_sec)}
          sub={traffic?.tx_total_bytes != null ? `Total ${formatBytes(traffic.tx_total_bytes)}` : undefined}
        />
      </div>
      <TrafficChart history={history} interfaceName={primary?.name || traffic?.interface_name || null} />
    </MonitorCard>
  );
}

function MonitorHardwareView({ snapshot }: { snapshot: RemoteMonitorSnapshot }) {
  const os = snapshot.host.os;
  const totalDiskSize = snapshot.disks.devices.reduce(
    (total, device) => total + (device.size_bytes || 0),
    0,
  );

  return (
    <>
      <section className="monitor-hardware-profile">
        <div className="monitor-hardware-mark">
          <Server className="ui-icon" aria-hidden="true" />
        </div>
        <div className="monitor-hardware-title">
          <strong>{snapshot.host.hostname || t("远程主机", "Remote host")}</strong>
          <span>{[os?.name, os?.version].filter(Boolean).join(" ") || "Linux"}</span>
        </div>
      </section>

      <MonitorCard icon={<Server className="ui-icon" aria-hidden="true" />} title={t("系统信息", "System info")}>
        <div className="monitor-hardware-kv-list">
          <HardwareKv label={t("操作系统", "Operating system")} value={[os?.name, os?.version].filter(Boolean).join(" ") || t("未识别", "Unknown")} />
          <HardwareKv label={t("内核", "Kernel")} value={os?.kernel || t("未识别", "Unknown")} />
          <HardwareKv label={t("架构", "Architecture")} value={os?.arch || t("未识别", "Unknown")} />
          <HardwareKv label={t("运行时间", "Uptime")} value={formatUptime(snapshot.host.uptime_seconds)} />
        </div>
      </MonitorCard>

      <MonitorCard
        badge={formatLogicalCpuCount(snapshot.cpu)}
        errors={snapshot.cpu.errors}
        icon={<Cpu className="ui-icon" aria-hidden="true" />}
        title={t("处理器", "Processor")}
      >
        <div className="monitor-hardware-part-list">
          <HardwarePart
            icon={<Cpu className="ui-icon" aria-hidden="true" />}
            title={snapshot.cpu.model || t("CPU 型号未识别", "Unknown CPU")}
            detail={t("{0} · 当前 {1}", "{0} · Now {1}", formatCoreShape(snapshot.cpu), formatFrequency(snapshot.cpu.current_frequency_mhz))}
            badge={t("最大 {0}", "Max {0}", formatFrequency(snapshot.cpu.max_frequency_mhz))}
          />
        </div>
      </MonitorCard>

      {snapshot.gpus.length > 0 ? (
        <MonitorCard
          badge={t("{0} 张卡", "{0} cards", snapshot.gpus.length.toString())}
          icon={<Gpu className="ui-icon" aria-hidden="true" />}
          title={t("加速卡", "Accelerators")}
        >
          <div className="monitor-hardware-part-list">
            {snapshot.gpus.map((gpu) => (
              <HardwarePart
                badge={formatBytePair(gpu.memory_used_bytes, gpu.memory_total_bytes)}
                detail={[
                  gpu.temperature_celsius != null ? `${gpu.temperature_celsius.toFixed(0)}°C` : null,
                  gpu.power_watts != null ? `${gpu.power_watts.toFixed(0)} W` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                icon={<Gpu className="ui-icon" aria-hidden="true" />}
                key={`${gpu.index.toString()}-${gpu.name}`}
                title={`GPU ${gpu.index.toString()} · ${gpu.name}`}
              />
            ))}
          </div>
        </MonitorCard>
      ) : null}

      <MonitorCard
        badge={formatBytes(totalDiskSize)}
        icon={<Database className="ui-icon" aria-hidden="true" />}
        title={t("存储与网络", "Storage and network")}
      >
        <div className="monitor-hardware-part-list">
          {snapshot.disks.devices.map((device) => (
            <HardwarePart
              badge={device.transport || device.type}
              detail={(device.mount_points || []).join(", ") || t("未挂载", "Unmounted")}
              icon={<Database className="ui-icon" aria-hidden="true" />}
              key={device.name}
              title={`${device.name} · ${device.model || "Storage Device"}`}
            />
          ))}
          {snapshot.network.primary ? (
            <HardwarePart
              badge={snapshot.network.primary.state || "unknown"}
              detail={`${snapshot.network.primary.ipv4 || t("无 IPv4", "No IPv4")} · ${formatNetworkSpeed(snapshot.network.primary.speed_mbps)}`}
              icon={<Network className="ui-icon" aria-hidden="true" />}
              title={snapshot.network.primary.display_name || snapshot.network.primary.name}
            />
          ) : null}
        </div>
      </MonitorCard>
    </>
  );
}

function MonitorNetworkView({
  history,
  network,
}: {
  history: RemoteMonitorSnapshot[];
  network: RemoteNetworkSummary;
}) {
  const interfaces = network.interfaces || [];

  return (
    <>
      <NetworkCard history={history} network={network} />
      <MonitorCard badge={t("{0} 个接口", "{0} interfaces", interfaces.length.toString())} title={t("接口列表", "Interfaces")}>
        <div className="monitor-interface-list">
          {interfaces.length ? (
            interfaces.map((item) => (
              <div className="monitor-interface-row" key={item.name}>
                <span>
                  <strong>{item.display_name || item.name}</strong>
                  <small>{item.name} · {item.ipv4 || item.ipv6 || t("无 IP", "No IP")}</small>
                </span>
                <em className={item.is_virtual ? "virtual" : undefined}>
                  {item.is_virtual ? t("虚拟", "Virtual") : item.state || "unknown"}
                </em>
              </div>
            ))
          ) : (
            <p className="monitor-muted-copy">{t("未采集到可展示网卡。", "No interfaces found.")}</p>
          )}
        </div>
      </MonitorCard>
    </>
  );
}

function MonitorProcessView({
  busyOnly,
  processErrors,
  query,
  selectedProcess,
  snapshot,
  onBusyOnlyChange,
  onProcessQueryChange,
  onProcessSelect,
  onProcessSignal,
  onRefresh,
}: {
  busyOnly: boolean;
  processErrors: Record<number, string>;
  query: string;
  selectedProcess: RemoteProcessSummary | null;
  snapshot: RemoteMonitorSnapshot;
  onBusyOnlyChange: (busyOnly: boolean) => void;
  onProcessQueryChange: (query: string) => void;
  onProcessSelect: (pid: number | null) => void;
  onProcessSignal: (process: RemoteProcessSummary, signal: RemoteProcessSignal) => void;
  onRefresh: () => void;
}) {
  const normalizedQuery = query.trim().toLowerCase();
  const processes = snapshot.processes.items
    .filter((process) => {
      const haystack = `${process.pid.toString()} ${process.user || ""} ${process.command} ${process.args || ""}`.toLowerCase();
      const matchesQuery = !normalizedQuery || haystack.includes(normalizedQuery);
      const matchesBusy =
        !busyOnly || (process.cpu_percent || 0) >= 1 || (process.memory_percent || 0) >= 1;
      return matchesQuery && matchesBusy;
    })
    .slice()
    .sort((left, right) => {
      const cpuDelta = (right.cpu_percent || 0) - (left.cpu_percent || 0);
      if (cpuDelta !== 0) {
        return cpuDelta;
      }
      return (right.memory_percent || 0) - (left.memory_percent || 0);
    });

  return (
    <MonitorCard badge={busyOnly ? t("热点进程", "Top processes") : t("全部进程", "All processes")} errors={snapshot.processes.errors} title={t("进程管理", "Processes")}>
      <div className="monitor-process-tools">
        <label className="monitor-search-field">
          <Search className="ui-icon" aria-hidden="true" />
          <input
            aria-label={t("搜索进程", "Search processes")}
            placeholder={t("搜索进程...", "Search processes…")}
            value={query}
            onChange={(event) => onProcessQueryChange(event.target.value)}
          />
        </label>
        <Tooltip label={busyOnly ? t("显示全部进程", "Show all processes") : t("只看热点进程", "Show top processes only")}>
          <button
            className={`monitor-icon-action ${busyOnly ? "active" : ""}`}
            type="button"
            aria-label={busyOnly ? t("显示全部进程", "Show all processes") : t("只看热点进程", "Show top processes only")}
            aria-pressed={busyOnly}
            onClick={() => onBusyOnlyChange(!busyOnly)}
          >
            <Filter className="ui-icon" aria-hidden="true" />
          </button>
        </Tooltip>
        <Tooltip label={t("刷新进程", "Refresh processes")}>
          <button className="monitor-icon-action" type="button" aria-label={t("刷新进程", "Refresh processes")} onClick={onRefresh}>
            <RefreshCw className="ui-icon" aria-hidden="true" />
          </button>
        </Tooltip>
      </div>

      {selectedProcess ? (
        <div className="monitor-process-detail">
          <Info className="ui-icon" aria-hidden="true" />
          <span>
            <strong>{selectedProcess.command}</strong>
            {selectedProcess.args || `PID ${selectedProcess.pid.toString()}`}
          </span>
          <button type="button" onClick={() => onProcessSelect(null)}>{t("关闭", "Close")}</button>
        </div>
      ) : null}

      <div className="monitor-process-head">
        <span>NAME / PID</span>
        <span>CPU% ↓</span>
        <span>MEM%</span>
        <span>ACT</span>
      </div>
      <div className="monitor-process-list">
        {processes.length ? (
          processes.map((process) => {
            const cpuStatus = pendingStatus(process.cpu_percent);
            const memoryStatus = pendingStatus(process.memory_percent);
            return (
              <div
                className={`monitor-process-row ${selectedProcess?.pid === process.pid ? "is-focused" : ""}`}
                key={process.pid}
              >
                <span className="monitor-process-main">
                  <strong className="monitor-process-name">{process.command}</strong>
                  <span className="monitor-process-pid">{formatProcessMeta(process)}</span>
                </span>
                <span
                  className={`monitor-process-metric ${cpuStatus ? "is-pending" : (process.cpu_percent || 0) >= 80 ? "hot" : ""}`}
                  title={cpuStatus}
                >
                  {formatPercent(process.cpu_percent, 1)}
                </span>
                <span
                  className={`monitor-process-metric ${memoryStatus ? "is-pending" : ""}`}
                  title={memoryStatus}
                >
                  {formatPercent(process.memory_percent, 1)}
                </span>
                <span className="monitor-process-actions">
                  <Tooltip label={t("查看详情", "View details")}>
                    <button
                      className="monitor-process-action-button"
                      type="button"
                      aria-label={t("查看 {0} 详情", "View {0} details", process.command)}
                      onClick={() => onProcessSelect(process.pid)}
                    >
                      <Info className="ui-icon" aria-hidden="true" />
                    </button>
                  </Tooltip>
                  <Tooltip label={t("结束进程", "End process")}>
                    <button
                      className="monitor-process-action-button danger"
                      type="button"
                      aria-label={t("结束 {0}", "End {0}", process.command)}
                      disabled={!snapshot.processes.can_signal || process.pid <= 1}
                      onClick={() => onProcessSignal(process, "term")}
                    >
                      <CircleStop className="ui-icon" aria-hidden="true" />
                    </button>
                  </Tooltip>
                  <Tooltip label={t("强制结束", "Force quit")}>
                    <button
                      className="monitor-process-action-button danger"
                      type="button"
                      aria-label={t("强制结束 {0}", "Force quit {0}", process.command)}
                      disabled={!snapshot.processes.can_signal || process.pid <= 1}
                      onClick={() => onProcessSignal(process, "kill")}
                    >
                      <ShieldAlert className="ui-icon" aria-hidden="true" />
                    </button>
                  </Tooltip>
                </span>
                {processErrors[process.pid] ? (
                  <p className="monitor-process-error">{processErrors[process.pid]}</p>
                ) : null}
              </div>
            );
          })
        ) : (
          <p className="monitor-muted-copy">
            {busyOnly ? t("没有匹配的热点进程，可关闭筛选查看全部。", "No matching top processes. Clear filters to see all.") : t("没有匹配的进程。", "No matching processes.")}
          </p>
        )}
      </div>
    </MonitorCard>
  );
}

function MonitorCard({
  badge,
  children,
  errors,
  icon,
  title,
}: {
  badge?: string;
  children: ReactNode;
  errors?: MonitorSourceError[] | null;
  icon?: ReactNode;
  title: string;
}) {
  return (
    <section className="monitor-card">
      <div className="monitor-card-title-row">
        <span className="monitor-card-title">
          {icon}
          {title}
        </span>
        {badge ? <span className="monitor-small-pill">{badge}</span> : null}
      </div>
      <SourceErrors errors={errors} />
      {children}
    </section>
  );
}

function MetricTile({
  icon,
  label,
  sub,
  status,
  value,
}: {
  icon?: ReactNode;
  label: string;
  sub?: string;
  status?: string;
  value: string;
}) {
  const isPending = Boolean(status);
  const detail = status || sub;

  return (
    <div className="monitor-metric-tile">
      <div className="monitor-metric-head">
        <span className="monitor-metric-name">
          {icon}
          <span>{label}</span>
        </span>
      </div>
      <strong className={`monitor-metric-value ${isPending ? "is-pending" : ""}`}>{value}</strong>
      {detail ? (
        <span className={`monitor-metric-sub ${isPending ? "is-pending" : ""}`}>{detail}</span>
      ) : null}
    </div>
  );
}

function ProgressBar({ value }: { value?: number | null }) {
  return (
    <div className="monitor-bar">
      <span className="monitor-bar-fill" style={barStyle(value)} />
    </div>
  );
}

function Donut({ label, percent }: { label: string; percent: number }) {
  const value = clampPercent(percent);

  return (
    <div className="monitor-donut" style={{ "--donut-value": value.toFixed(2) } as CSSProperties}>
      <svg viewBox="0 0 120 120" aria-hidden="true">
        <circle className="monitor-donut-track" cx="60" cy="60" r="44" pathLength="100" />
        <circle
          className="monitor-donut-segment"
          cx="60"
          cy="60"
          r="44"
          pathLength="100"
          strokeDasharray={`${value.toFixed(2)} ${(100 - value).toFixed(2)}`}
        />
      </svg>
      <span className="monitor-donut-label">
        <strong>{label}</strong>
        <small>{t("占用", "Usage")}</small>
      </span>
    </div>
  );
}

function MemoryFactRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="monitor-memory-fact-row">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function LegendRow({ color, label, value }: { color: string; label: string; value: string }) {
  return (
    <div className="monitor-legend-row">
      <span className="monitor-legend-dot" style={{ "--legend-color": color } as CSSProperties} />
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function NetworkIdentity({ network }: { network: RemoteNetworkSummary }) {
  const primary = network.primary;

  if (!primary) {
    return <p className="monitor-muted-copy">{t("未识别到物理主网卡。", "No primary physical interface found.")}</p>;
  }

  return (
    <div className="monitor-network-identity">
      <span className="monitor-network-icon">
        <Network className="ui-icon" aria-hidden="true" />
      </span>
      <span className="monitor-network-main">
        <strong>{primary.display_name || primary.name}</strong>
        <span>{primary.name} · {primary.ipv4 || primary.ipv6 || t("无 IP", "No IP")}</span>
      </span>
      <span className={`monitor-small-pill ${primary.is_virtual ? "warn" : ""}`}>
        {primary.is_virtual ? t("虚拟", "Virtual") : formatNetworkSpeed(primary.speed_mbps)}
      </span>
    </div>
  );
}

function TrafficChart({
  history,
  interfaceName,
}: {
  history: RemoteMonitorSnapshot[];
  interfaceName: string | null;
}) {
  const samples = history
    .map((snapshot) => {
      const traffic = interfaceName
        ? snapshot.network.traffic.find((item) => item.interface_name === interfaceName)
        : snapshot.network.traffic[0];
      return {
        rx: traffic?.rx_bytes_per_sec || 0,
        tx: traffic?.tx_bytes_per_sec || 0,
      };
    })
    .slice(-24);
  const rxValues = samples.map((sample) => sample.rx);
  const txValues = samples.map((sample) => sample.tx);
  const maxValue = Math.max(1, ...rxValues, ...txValues);
  const rxPath = linePath(rxValues, maxValue);
  const txPath = linePath(txValues, maxValue);
  const rxArea = areaPath(rxValues, maxValue);

  return (
    <div className="monitor-traffic-chart">
      <svg viewBox="0 0 320 122" preserveAspectRatio="none" aria-hidden="true">
        <path className="monitor-chart-grid" d="M0 30H320M0 61H320M0 92H320" />
        {rxArea ? <path className="monitor-download-area" d={rxArea} /> : null}
        {rxPath ? <path className="monitor-download-line" d={rxPath} /> : null}
        {txPath ? <path className="monitor-upload-line" d={txPath} /> : null}
      </svg>
    </div>
  );
}

function HardwareKv({ label, value }: { label: string; value: string }) {
  return (
    <div className="monitor-hardware-kv-row">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function HardwarePart({
  badge,
  detail,
  icon,
  title,
}: {
  badge?: string | null;
  detail: string;
  icon: ReactNode;
  title: string;
}) {
  return (
    <article className="monitor-hardware-part">
      <span className="monitor-hardware-part-icon">{icon}</span>
      <span className="monitor-hardware-part-main">
        <strong>{title}</strong>
        <span>{detail || t("暂无详细信息", "No details")}</span>
      </span>
      {badge ? <span className="monitor-hardware-badge">{badge}</span> : null}
    </article>
  );
}

function MonitorActivityRow({
  detail,
  icon,
  title,
  tone,
}: {
  detail: string;
  icon: ReactNode;
  title: string;
  tone?: "warn";
}) {
  return (
    <div className="monitor-activity-row">
      <span className={`monitor-activity-icon ${tone || ""}`}>{icon}</span>
      <span className="monitor-activity-text">
        <strong>{title}</strong>
        <span>{detail}</span>
      </span>
    </div>
  );
}

function MonitorInlineAlert({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <section className="monitor-inline-alert">
      <AlertTriangle className="ui-icon" aria-hidden="true" />
      <span>{message}</span>
      <button type="button" onClick={onRetry}>{t("重试", "Retry")}</button>
    </section>
  );
}

function MonitorEmptyState({ title }: { title: string }) {
  return (
    <section className="monitor-empty-state">
      <Activity className="ui-icon" aria-hidden="true" />
      <span>{title}</span>
    </section>
  );
}

function SourceErrors({ errors }: { errors?: MonitorSourceError[] | null }) {
  if (!errors?.length) {
    return null;
  }

  return (
    <p className="monitor-card-warning">
      {errors.slice(0, 2).map((error) => error.message).join("；")}
    </p>
  );
}

function summarizeDisks(disks: RemoteDiskSummary) {
  return {
    total: disks.mounts.reduce((sum, mount) => sum + mount.total_bytes, 0),
    used: disks.mounts.reduce((sum, mount) => sum + mount.used_bytes, 0),
    read: disks.io.reduce((sum, item) => sum + (item.read_bytes_per_sec || 0), 0),
    write: disks.io.reduce((sum, item) => sum + (item.write_bytes_per_sec || 0), 0),
  };
}

function primaryTraffic(network: RemoteNetworkSummary) {
  const primary = network.primary;
  if (primary) {
    return network.traffic.find((item) => item.interface_name === primary.name) || network.traffic[0] || null;
  }
  return network.traffic[0] || null;
}

function sourceErrorCount(snapshot: RemoteMonitorSnapshot) {
  return [
    snapshot.host.errors,
    snapshot.cpu.errors,
    snapshot.memory.errors,
    snapshot.disks.errors,
    snapshot.network.errors,
    snapshot.processes.errors,
    ...snapshot.gpus.map((gpu) => gpu.errors),
  ].reduce((total, errors) => total + (errors?.length || 0), 0);
}

function hostMetaText(snapshot: RemoteMonitorSnapshot | null) {
  if (!snapshot) {
    return "SSH";
  }
  const os = snapshot.host.os;
  return [os?.name, os?.version, os?.arch].filter(Boolean).join(" · ") || "Linux";
}

function processConfirmLabel(signal?: RemoteProcessSignal) {
  if (signal === "kill") {
    return t("强制结束", "Force quit");
  }
  if (signal === "hup") {
    return t("重新加载", "Reload");
  }
  return t("结束进程", "End process");
}

function processConfirmDescription(target: ProcessActionTarget | null) {
  if (!target) {
    return t("确认要操作该进程吗？", "Confirm process action?");
  }
  const signalLabel = target.signal === "kill" ? "SIGKILL" : target.signal === "hup" ? "SIGHUP" : "SIGTERM";
  return t("将向 {0} · PID {1} 发送 {2}。失败时进程行会保留并显示错误。", "Send {2} to {0} · PID {1}. On failure, the row will show the error.", target.command, target.pid.toString(), signalLabel);
}

function formatProcessMeta(process: RemoteProcessSummary) {
  return [
    `PID ${process.pid.toString()}`,
    process.user || "unknown",
    process.state ? t("状态 {0}", "Status {0}", process.state) : null,
  ].filter(Boolean).join(" · ");
}

function percentOf(used?: number | null, total?: number | null) {
  if (used == null || total == null || total <= 0) {
    return null;
  }
  return (used / total) * 100;
}

function clampPercent(value?: number | null) {
  if (value == null || !Number.isFinite(value)) {
    return 0;
  }
  return Math.min(100, Math.max(0, value));
}

function barStyle(value?: number | null) {
  const percent = clampPercent(value);
  return {
    "--value": `${percent.toFixed(2)}%`,
    "--bar-color": percent >= 80 ? "#d97706" : "var(--mx-primary)",
  } as CSSProperties;
}

function formatPercent(value?: number | null, digits = 0) {
  if (value == null || !Number.isFinite(value)) {
    return pendingMetricValue;
  }
  return `${value.toFixed(digits)}%`;
}

function formatFrequency(value?: number | null) {
  if (value == null || !Number.isFinite(value) || value <= 0) {
    return pendingMetricValue;
  }
  if (value >= 1000) {
    return `${(value / 1000).toFixed(2)} GHz`;
  }
  return `${value.toFixed(0)} MHz`;
}

function formatBytes(value?: number | null) {
  if (value == null || !Number.isFinite(value)) {
    return pendingMetricValue;
  }
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let next = Math.max(0, value);
  let unitIndex = 0;
  while (next >= 1024 && unitIndex < units.length - 1) {
    next /= 1024;
    unitIndex += 1;
  }
  const digits = unitIndex <= 1 ? 0 : next >= 100 ? 0 : 1;
  return `${next.toFixed(digits)} ${units[unitIndex]}`;
}

function formatByteRate(value?: number | null) {
  if (value == null || !Number.isFinite(value)) {
    return pendingMetricValue;
  }
  return `${formatBytes(value)}/s`;
}

function formatBytePair(used?: number | null, total?: number | null) {
  if (used == null && total == null) {
    return pendingMetricValue;
  }
  if (total == null) {
    return formatBytes(used);
  }
  return `${formatBytes(used || 0)} / ${formatBytes(total)}`;
}

function pendingStatus(value?: number | null, label = t("采样中", "Sampling")) {
  return value == null || !Number.isFinite(value) ? label : undefined;
}

function pendingPositiveStatus(value?: number | null, label = t("采样中", "Sampling")) {
  return value == null || !Number.isFinite(value) || value <= 0 ? label : undefined;
}

function formatNetworkSpeed(value?: number | null) {
  if (value == null || !Number.isFinite(value) || value <= 0) {
    return t("未知速率", "Unknown rate");
  }
  return value >= 1000 ? `${(value / 1000).toFixed(1)}GbE` : `${value.toFixed(0)}Mbps`;
}

function formatUptime(seconds?: number | null) {
  if (seconds == null || !Number.isFinite(seconds)) {
    return t("运行时间未知", "Unknown uptime");
  }
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) {
    return t("{0} 天 {1} 小时", "{0}d {1}h", days.toString(), hours.toString());
  }
  if (hours > 0) {
    return t("{0} 小时 {1} 分", "{0}h {1}m", hours.toString(), minutes.toString());
  }
  return t("{0} 分钟", "{0} min", minutes.toString());
}

function formatLoadAvg(loadAvg?: [number, number, number] | null) {
  if (!loadAvg) {
    return t("负载采样中", "Sampling load");
  }
  return `Load ${loadAvg.map((item) => item.toFixed(2)).join(" / ")}`;
}

function formatTime(value: number) {
  return new Date(value).toLocaleTimeString(getLanguage(), {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function linePath(values: number[], maxValue: number) {
  if (values.length === 0) {
    return "";
  }
  if (values.length === 1) {
    const y = chartY(values[0], maxValue);
    return `M0 ${y.toFixed(2)}L320 ${y.toFixed(2)}`;
  }
  return values
    .map((value, index) => {
      const x = (index / (values.length - 1)) * 320;
      const y = chartY(value, maxValue);
      return `${index === 0 ? "M" : "L"}${x.toFixed(2)} ${y.toFixed(2)}`;
    })
    .join("");
}

function areaPath(values: number[], maxValue: number) {
  const path = linePath(values, maxValue);
  if (!path) {
    return "";
  }
  return `${path}L320 122L0 122Z`;
}

function chartY(value: number, maxValue: number) {
  const normalized = maxValue > 0 ? value / maxValue : 0;
  return 112 - Math.min(1, Math.max(0, normalized)) * 94;
}

function formatError(error: unknown) {
  if (typeof error === "object" && error !== null && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}
