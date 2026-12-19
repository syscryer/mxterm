import { calculateVirtualWindow, type VirtualWindowInput } from "../../shared/ui/virtualWindow.ts";

export type DockerVirtualWindowInput = Omit<VirtualWindowInput, "rowHeight"> & { rowHeight?: number };

const cardHeight = 76;
const cardGap = 8;
export const dockerRowStep = cardHeight + cardGap;

export function calculateDockerVirtualWindow(input: DockerVirtualWindowInput) {
  return calculateVirtualWindow({ ...input, rowHeight: input.rowHeight ?? cardHeight, gap: input.gap ?? cardGap });
}
