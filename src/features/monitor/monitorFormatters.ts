import { t } from "../../shared/i18n/language.ts";
import type { RemoteCpuSummary } from "./monitorTypes";

const ordinaryThreadsPerCoreLimit = 2;

function positiveCount(value?: number | null) {
  return value && value > 0 ? value : null;
}

function logicalCpuCount(cpu: RemoteCpuSummary) {
  return positiveCount(cpu.logical_cores) || cpu.cores.length || null;
}

function shouldDisplayThreadOnlyTopology(cpu: RemoteCpuSummary) {
  const physical = positiveCount(cpu.physical_cores);
  const logical = logicalCpuCount(cpu);
  return !cpu.is_virtualized && physical != null && logical != null && logical > physical * ordinaryThreadsPerCoreLimit;
}

export function formatCoreShape(cpu: RemoteCpuSummary) {
  if (cpu.is_virtualized) {
    return t("虚拟化 · {0}", "Virtualization · {0}", formatLogicalCpuCount(cpu));
  }

  if (shouldDisplayThreadOnlyTopology(cpu)) {
    return formatLogicalCpuCount(cpu);
  }

  const physical = positiveCount(cpu.physical_cores);
  const logical = logicalCpuCount(cpu);
  const physicalLabel = physical ? t("{0} 核", "{0} cores", physical.toString()) : t("核心未获取", "Unknown cores");
  const logicalLabel = logical ? t("{0} 线程", "{0} threads", logical.toString()) : t("线程未获取", "Unknown threads");
  const sockets = cpu.sockets || 1;
  return t("{0} 路 · {1} · {2}", "{0} sockets · {1} · {2}", sockets.toString(), physicalLabel, logicalLabel);
}

export function formatCpuTopologyBadge(cpu: RemoteCpuSummary) {
  const physical = positiveCount(cpu.physical_cores);
  const logical = logicalCpuCount(cpu);

  if (cpu.is_virtualized && logical) {
    return `${logical.toString()} vCPU`;
  }
  if (shouldDisplayThreadOnlyTopology(cpu) && logical) {
    return t("{0} 线程", "{0} threads", logical.toString());
  }
  if (physical && logical) {
    return t("{0} 核 / {1} 线程", "{0} cores / {1} threads", physical.toString(), logical.toString());
  }
  if (physical) {
    return t("{0} 核", "{0} cores", physical.toString());
  }
  if (logical) {
    return t("{0} 线程", "{0} threads", logical.toString());
  }
  return undefined;
}

export function formatLogicalCpuCount(cpu: RemoteCpuSummary) {
  const logical = logicalCpuCount(cpu);
  if (!logical) {
    return cpu.is_virtualized ? t("vCPU 未获取", "Unknown vCPU") : t("线程未获取", "Unknown threads");
  }
  return cpu.is_virtualized ? `${logical.toString()} vCPU` : t("{0} 线程", "{0} threads", logical.toString());
}
