export interface NativeAppearance {
  chrome_fill: number;
  chrome_active: number;
  panel: number;
  text: number;
  muted: number;
  line: number;
  primary: number;
  danger: number;
  reduced_motion: boolean;
}

/** Snapshot the resolved app tokens for native windows outside the WebView. */
export function readNativeAppearance(): NativeAppearance | undefined {
  const root = document.querySelector(".app-shell");
  if (!root) return undefined;
  const styles = getComputedStyle(root);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return undefined;
  const color = (...layers: string[]) => {
    context.clearRect(0, 0, 1, 1);
    // A native title bar needs an opaque base even when the app uses glass.
    for (const token of ["--mx-panel-soft", "--mx-bg", ...layers]) {
      context.fillStyle = styles.getPropertyValue(token).trim();
      context.fillRect(0, 0, 1, 1);
    }
    const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
    return r | (g << 8) | (b << 16);
  };
  return {
    chrome_fill: color("--mx-chrome-fill"),
    chrome_active: color("--mx-chrome-fill", "--mx-chrome-active"),
    panel: color("--mx-panel"), text: color("--mx-text"),
    muted: color("--mx-muted"), line: color("--mx-line"),
    primary: color("--mx-primary"), danger: color("--mx-danger"),
    reduced_motion: matchMedia("(prefers-reduced-motion: reduce)").matches,
  };
}
