import type { CSSProperties } from "react";
import { Monitor, MonitorPlay, type LucideIcon } from "lucide-react";
import {
  siAlibabacloud,
  siAlmalinux,
  siAlpinelinux,
  siApple,
  siArchlinux,
  siCentos,
  siDebian,
  siDeepin,
  siFedora,
  siFreebsd,
  siGentoo,
  siKalilinux,
  siLinux,
  siLinuxmint,
  siManjaro,
  siNixos,
  siOpensuse,
  siRedhat,
  siRockylinux,
  siSuse,
  siUbuntu,
  type SimpleIcon,
} from "simple-icons";
import type { ConnectionProfile } from "./connectionTypes";

export type ConnectionSystemKind =
  | "ubuntu"
  | "debian"
  | "deepin"
  | "gentoo"
  | "kali"
  | "kylin"
  | "neokylin"
  | "openkylin"
  | "ubuntukylin"
  | "linuxmint"
  | "manjaro"
  | "nixos"
  | "centos"
  | "rocky"
  | "almalinux"
  | "redhat"
  | "fedora"
  | "arch"
  | "alpine"
  | "suse"
  | "opensuse"
  | "freebsd"
  | "macos"
  | "alinux"
  | "rdp"
  | "vnc"
  | "uulan"
  | "linux";

interface ConnectionSystemLogoProps {
  compact?: boolean;
  connection?: ConnectionProfile;
  decorative?: boolean;
  kind?: ConnectionSystemKind;
}

interface ConnectionSystemIconDefinition {
  label?: string;
}

interface CustomIconDefinition extends ConnectionSystemIconDefinition {
  kind: "custom";
  icon: typeof WindowsSystemLogo;
  color: string;
}

interface SimpleIconDefinition extends ConnectionSystemIconDefinition {
  kind: "simple";
  icon: SimpleIcon;
}

interface LucideIconDefinition extends ConnectionSystemIconDefinition {
  kind: "lucide";
  icon: LucideIcon;
}

type ConnectionSystemIconEntry =
  | CustomIconDefinition
  | SimpleIconDefinition
  | LucideIconDefinition;

const CONNECTION_SYSTEM_ICONS: Record<ConnectionSystemKind, ConnectionSystemIconEntry> = {
  alinux: { kind: "simple", icon: siAlibabacloud, label: "Alibaba Cloud Linux" },
  almalinux: { kind: "simple", icon: siAlmalinux },
  alpine: { kind: "simple", icon: siAlpinelinux },
  arch: { kind: "simple", icon: siArchlinux },
  centos: { kind: "simple", icon: siCentos },
  debian: { kind: "simple", icon: siDebian },
  deepin: { kind: "simple", icon: siDeepin },
  fedora: { kind: "simple", icon: siFedora },
  freebsd: { kind: "simple", icon: siFreebsd },
  gentoo: { kind: "simple", icon: siGentoo },
  kali: { kind: "simple", icon: siKalilinux },
  kylin: { kind: "custom", icon: KylinSystemLogo, label: "Kylin Linux", color: "var(--mx-kylin-blue)" },
  linux: { kind: "simple", icon: siLinux },
  linuxmint: { kind: "simple", icon: siLinuxmint },
  macos: { kind: "simple", icon: siApple, label: "macOS" },
  manjaro: { kind: "simple", icon: siManjaro },
  neokylin: { kind: "simple", icon: siLinux, label: "NeoKylin" },
  nixos: { kind: "simple", icon: siNixos },
  openkylin: { kind: "simple", icon: siLinux, label: "openKylin" },
  opensuse: { kind: "simple", icon: siOpensuse },
  rdp: { kind: "custom", icon: WindowsSystemLogo, label: "RDP", color: "#1793d1" },
  redhat: { kind: "simple", icon: siRedhat, label: "Red Hat Enterprise Linux" },
  rocky: { kind: "simple", icon: siRockylinux },
  suse: { kind: "simple", icon: siSuse },
  ubuntu: { kind: "simple", icon: siUbuntu },
  ubuntukylin: { kind: "simple", icon: siUbuntu, label: "Ubuntu Kylin" },
  uulan: { kind: "lucide", icon: MonitorPlay, label: "UULAN" },
  vnc: { kind: "lucide", icon: Monitor, label: "VNC" },
};

export function ConnectionSystemLogo({
  compact = false,
  connection,
  decorative = false,
  kind,
}: ConnectionSystemLogoProps) {
  const resolvedKind = kind || (connection ? inferConnectionSystemKind(connection) : "linux");
  const definition = CONNECTION_SYSTEM_ICONS[resolvedKind];
  const label = getConnectionSystemLabel(resolvedKind);
  const style = {
    "--os-logo-color":
      definition.kind === "simple"
        ? getSystemLogoColor(definition.icon)
        : definition.kind === "custom"
          ? definition.color
          : "var(--mx-primary)",
  } as CSSProperties;

  return (
    <span
      className={compact ? `os-logo ${resolvedKind} compact` : `os-logo ${resolvedKind}`}
      style={style}
      aria-hidden={decorative || undefined}
      aria-label={decorative ? undefined : label}
      data-system-kind={resolvedKind}
      title={decorative ? undefined : label}
    >
      {definition.kind === "custom" ? (
        <definition.icon ariaHidden />
      ) : definition.kind === "lucide" ? (
        <definition.icon className="ui-icon" aria-hidden="true" />
      ) : (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path fill="currentColor" d={definition.icon.path} />
        </svg>
      )}
    </span>
  );
}

export function inferConnectionSystemKind(connection: ConnectionProfile): ConnectionSystemKind {
  if (connection.protocol === "rdp") {
    return "rdp";
  }
  if (connection.protocol === "uulan") return "uulan";
  if (connection.protocol === "vnc") {
    return "vnc";
  }

  const remoteKind = inferSystemKindFromText(
    [
      connection.remote_os_id || "",
      connection.remote_os_name || "",
      connection.remote_os_version || "",
    ].join(" "),
  );
  if (remoteKind) {
    return remoteKind;
  }

  const text = [
    connection.name,
    connection.notes || "",
    connection.group || "",
    connection.username,
    connection.host,
  ]
    .join(" ")
    .toLowerCase();

  const localKind = inferSystemKindFromText(text);
  if (localKind) {
    return localKind;
  }

  if (connection.id === "demo-dev-core" || connection.id === "demo-cloud-ubuntu") return "ubuntu";
  if (connection.id === "demo-test-web" || connection.id === "demo-dev-k8s") return "debian";
  if (connection.id === "demo-bastion") return "macos";
  if (connection.id === "demo-stage") return "centos";
  return "linux";
}

function inferSystemKindFromText(rawText: string): ConnectionSystemKind | null {
  const text = rawText.toLowerCase().replace(/_/g, " ");

  // Check distribution names before parent families such as Ubuntu or Debian.
  const systemText = text.replace(/\bapache[\s-]*kylin\b/g, "");
  if (/\bopen[\s-]*kylin(?:v?\d+)?\b|开放麒麟/.test(systemText)) return "openkylin";
  if (/\bneo[\s-]*kylin(?:v?\d+)?\b|中标麒麟/.test(systemText)) return "neokylin";
  if (/\bubuntu[\s-]*kylin(?:v?\d+)?\b|优麒麟/.test(systemText)) return "ubuntukylin";
  if (/\bkylin(?:linux|os|sec)?(?:v?\d+)?\b|麒麟/.test(systemText)) return "kylin";
  if (/\bdeepin\b|深度操作系统/.test(text)) return "deepin";
  if (/\blinux\s*mint\b/.test(text)) return "linuxmint";
  if (/\bkali(?:linux)?\b/.test(text)) return "kali";
  if (/\bmanjaro\b/.test(text)) return "manjaro";
  if (/\bgentoo\b/.test(text)) return "gentoo";
  if (/\bnixos\b/.test(text)) return "nixos";
  if (matchesSystemText(text, [/\balibaba\b/, /\baliyun\b/, /\balinux\b/, /\banolis\b/])) {
    return "alinux";
  }
  if (matchesSystemText(text, [/\bubuntu\b/, /\bub\b/])) return "ubuntu";
  if (
    matchesSystemText(text, [
      /\bdebian\b/,
      /\braspbian\b/,
      /\barmbian\b/,
      /\borangepi\b/,
      /\borange pi\b/,
      "香橙",
    ])
  ) {
    return "debian";
  }
  if (matchesSystemText(text, [/\bmacos\b/, /\bmac\b/, /\bdarwin\b/, /\bm4-/])) return "macos";
  if (matchesSystemText(text, [/\bcentos\b/, /\bcent os\b/])) return "centos";
  if (matchesSystemText(text, [/\brocky\b/, /\brocky linux\b/])) return "rocky";
  if (matchesSystemText(text, [/\balma\b/, /\balmalinux\b/, /\balma linux\b/])) {
    return "almalinux";
  }
  if (matchesSystemText(text, [/\brhel\b/, /\bredhat\b/, /\bred hat\b/])) return "redhat";
  if (matchesSystemText(text, [/\bfedora\b/])) return "fedora";
  if (matchesSystemText(text, [/\barch\b/, /\barchlinux\b/, /\barch linux\b/])) return "arch";
  if (matchesSystemText(text, [/\balpine\b/, /\balpine linux\b/])) return "alpine";
  if (matchesSystemText(text, [/\bopensuse\b/, /\bopen suse\b/])) return "opensuse";
  if (matchesSystemText(text, [/\bsuse\b/])) return "suse";
  if (matchesSystemText(text, [/\bfreebsd\b/, /\bfree bsd\b/])) return "freebsd";
  return null;
}

export function getConnectionSystemLabel(kind: ConnectionSystemKind) {
  const definition = CONNECTION_SYSTEM_ICONS[kind];
  if (definition.label) {
    return definition.label;
  }

  if (definition.kind === "simple") {
    return definition.icon.title;
  }

  return kind.toUpperCase();
}

function getSystemLogoColor(icon: SimpleIcon) {
  if (!icon.hex || icon.hex === "000000" || icon.hex === "FFFFFF") {
    return "var(--mx-text)";
  }

  return `#${icon.hex}`;
}

function matchesSystemText(text: string, patterns: Array<RegExp | string>) {
  return patterns.some((pattern) =>
    typeof pattern === "string" ? text.includes(pattern) : pattern.test(text),
  );
}

function KylinSystemLogo({ ariaHidden = false }: { ariaHidden?: boolean }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden={ariaHidden} fill="var(--mx-kylin-blue)">
      <path d="M.5 15 4.5 8 8 5.5 11.5 1.5 10.5 4.6 15 0 13.2 5.2 14.7 9.2 11.3 12.5 16.5 16 21.5 18 25.5 15.4 27.2 12.5 31.5 11 30.4 16.3 26 17 23.5 19.1 25 26 21.6 29 22 31.5 17.5 31.5 21 26 19.1 25.2 16.2 29.5 12.3 29.5 17.1 24.1 15.1 22 10 24 6.7 23.5 5 26.5 5.4 30.5H.7L3.8 27 2.7 21Z" />
      <path fill="var(--mx-kylin-deep)" d="M.5 15 4.5 8 3.1 16 2.7 21ZM8 5.5 13.2 5.2 8.4 7.7 11.3 12.5 8 12ZM3.8 27 4.7 21.6 10 21 6.7 23.5 5 26.5 5.4 30.5H.7ZM10 21 21.5 18 15.1 22 10 24ZM17.1 24.1 19.1 25.2 16.2 29.5H12.3ZM21 26 23.8 21.2 25 26 21.6 29 22 31.5H17.5Z" />
      <path fill="var(--mx-kylin-light)" d="M8.4 7.7 13.2 5.2 14.7 9.2ZM3.1 16 8 12 10.4 17.8 15.7 19.3 10 21 10.4 17.8ZM16.5 16 21.5 18 15.7 19.3ZM25.5 15.4 31.5 11 29.2 15.2Z" />
      <path fill="var(--mx-kylin-light)" opacity=".46" d="M.5 15 8 5.5 8 12 3.1 16ZM3.1 16 10.4 17.8 4.7 21.6 2.7 21ZM8 12 11.3 12.5 16.5 16 15.7 19.3ZM15.1 22 23.5 19.1 19.1 25.2Z" />
    </svg>
  );
}

function WindowsSystemLogo({ ariaHidden = false }: { ariaHidden?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden={ariaHidden}>
      <rect x="2.05" y="2.05" width="8.95" height="8.95" rx="0.88" fill="currentColor" opacity="0.92" />
      <rect x="13" y="2.05" width="8.95" height="8.95" rx="0.88" fill="currentColor" opacity="0.92" />
      <rect x="2.05" y="13" width="8.95" height="8.95" rx="0.88" fill="currentColor" opacity="0.92" />
      <rect x="13" y="13" width="8.95" height="8.95" rx="0.88" fill="currentColor" opacity="0.92" />
    </svg>
  );
}
