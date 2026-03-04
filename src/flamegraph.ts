import type { TraceData } from "./types";
import { colorForFilename, highlightColor } from "./color";
import { humanFileSize } from "./format";

interface LayoutRect {
  nodeIdx: number;
  x: number;
  width: number;
  depth: number;
}

const ROW_HEIGHT = 20;
const MIN_WIDTH_PX = 1;
const TEXT_MIN_WIDTH_PX = 40;

/**
 * Canvas-based flamegraph renderer.
 * Supports click-to-zoom, hover tooltips, and efficient re-rendering.
 */
export class Flamegraph {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private container: HTMLElement;
  private tooltip: HTMLElement;
  private data: TraceData;
  private values: Float64Array;
  private nAllocs: Float64Array;

  private rects: LayoutRect[] = [];
  private zoomNodeIdx = 0;
  private hoveredRect: LayoutRect | null = null;
  private maxDepth = 0;
  private canvasW = 0;

  constructor(
    canvas: HTMLCanvasElement,
    container: HTMLElement,
    tooltip: HTMLElement,
    data: TraceData,
    values: Float64Array,
    nAllocs: Float64Array
  ) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d")!;
    this.container = container;
    this.tooltip = tooltip;
    this.data = data;
    this.values = values;
    this.nAllocs = nAllocs;

    this.setupEvents();
    this.resize();
    window.addEventListener("resize", () => this.resize());
  }

  private resize(): void {
    const dpr = window.devicePixelRatio || 1;
    const w = this.container.clientWidth;
    this.canvasW = w;
    this.canvas.style.width = w + "px";
    // Height is set after layout
    this.canvas.width = w * dpr;
    this.relayout();
  }

  update(values: Float64Array, nAllocs: Float64Array): void {
    this.values = values;
    this.nAllocs = nAllocs;
    this.relayout();
  }

  private relayout(): void {
    this.rects = [];
    this.maxDepth = 0;
    const rootValue = this.values[this.zoomNodeIdx];
    if (rootValue > 0) {
      this.layoutNode(this.zoomNodeIdx, 0, 1, 0);
    }

    // Set canvas height based on max depth
    const dpr = window.devicePixelRatio || 1;
    const h = (this.maxDepth + 1) * ROW_HEIGHT + 4;
    this.canvas.height = h * dpr;
    this.canvas.style.height = h + "px";
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    this.draw();
  }

  private layoutNode(
    nodeIdx: number,
    x: number,
    width: number,
    depth: number
  ): void {
    const val = this.values[nodeIdx];
    if (val <= 0) return;

    const pxWidth = width * this.canvasW;
    if (pxWidth < MIN_WIDTH_PX) return;

    this.rects.push({ nodeIdx, x, width, depth });
    if (depth > this.maxDepth) this.maxDepth = depth;

    const children = this.data.nodes.children[nodeIdx];
    let childX = x;
    for (let i = 0; i < children.length; i++) {
      const childIdx = children[i];
      const childVal = this.values[childIdx];
      if (childVal <= 0) continue;
      const childWidth = width * (childVal / val);
      this.layoutNode(childIdx, childX, childWidth, depth + 1);
      childX += childWidth;
    }
  }

  private draw(): void {
    const ctx = this.ctx;
    const w = this.canvasW;
    const h = (this.maxDepth + 1) * ROW_HEIGHT + 4;
    ctx.clearRect(0, 0, w, h);

    const strings = this.data.strings;
    const nodes = this.data.nodes;

    ctx.font = "11px monospace";
    ctx.textBaseline = "middle";

    for (let i = 0; i < this.rects.length; i++) {
      const rect = this.rects[i];
      const px = rect.x * w;
      const pw = rect.width * w;
      const py = rect.depth * ROW_HEIGHT;

      // Color by file extension
      const filename = strings[nodes.filename[rect.nodeIdx]];
      const isHovered = this.hoveredRect === rect;
      ctx.fillStyle = isHovered ? highlightColor() : colorForFilename(filename);
      ctx.fillRect(px, py, pw - 0.5, ROW_HEIGHT - 1);

      // Text label if wide enough
      if (pw > TEXT_MIN_WIDTH_PX) {
        ctx.fillStyle = "#000";
        const funcName = strings[nodes.function[rect.nodeIdx]];
        const label = funcName || strings[nodes.name[rect.nodeIdx]];
        ctx.save();
        ctx.beginPath();
        ctx.rect(px + 2, py, pw - 4, ROW_HEIGHT);
        ctx.clip();
        ctx.fillText(label, px + 3, py + ROW_HEIGHT / 2);
        ctx.restore();
      }
    }
  }

  private setupEvents(): void {
    this.canvas.addEventListener("mousemove", (e) => this.onMouseMove(e));
    this.canvas.addEventListener("mouseleave", () => this.onMouseLeave());
    this.canvas.addEventListener("click", (e) => this.onClick(e));
    document.addEventListener("keyup", (e) => {
      if (e.code === "Escape") this.resetZoom();
    });
  }

  private rectAtPoint(
    clientX: number,
    clientY: number
  ): LayoutRect | null {
    const canvasRect = this.canvas.getBoundingClientRect();
    const mx = clientX - canvasRect.left;
    const my = clientY - canvasRect.top;
    const depth = Math.floor(my / ROW_HEIGHT);

    // Linear scan within depth — rects are in layout order
    for (let i = 0; i < this.rects.length; i++) {
      const r = this.rects[i];
      if (r.depth !== depth) continue;
      const rx = r.x * this.canvasW;
      const rw = r.width * this.canvasW;
      if (mx >= rx && mx < rx + rw) return r;
    }
    return null;
  }

  private onMouseMove(e: MouseEvent): void {
    const rect = this.rectAtPoint(e.clientX, e.clientY);
    const changed = rect !== this.hoveredRect;
    this.hoveredRect = rect;

    if (rect) {
      this.showTooltip(e, rect);
      this.canvas.style.cursor = "pointer";
    } else {
      this.hideTooltip();
      this.canvas.style.cursor = "default";
    }

    if (changed) this.draw();
  }

  private onMouseLeave(): void {
    if (this.hoveredRect) {
      this.hoveredRect = null;
      this.hideTooltip();
      this.draw();
    }
  }

  private onClick(e: MouseEvent): void {
    const rect = this.rectAtPoint(e.clientX, e.clientY);
    if (rect && rect.nodeIdx !== this.zoomNodeIdx) {
      this.zoomNodeIdx = rect.nodeIdx;
      this.hoveredRect = null;
      this.hideTooltip();
      this.relayout();
    }
  }

  resetZoom(): void {
    if (this.zoomNodeIdx !== 0) {
      this.zoomNodeIdx = 0;
      this.hoveredRect = null;
      this.hideTooltip();
      this.relayout();
    }
  }

  private showTooltip(e: MouseEvent, rect: LayoutRect): void {
    const nodes = this.data.nodes;
    const strings = this.data.strings;
    const idx = rect.nodeIdx;

    const func = strings[nodes.function[idx]];
    const file = strings[nodes.filename[idx]];
    const line = nodes.lineno[idx];
    const bytes = this.values[idx];
    const allocs = this.nAllocs[idx];

    const lines = [
      `${func}`,
      `${file}:${line}`,
      `${humanFileSize(bytes)} total`,
      `${allocs} allocation${allocs !== 1 ? "s" : ""}`,
    ];

    this.tooltip.textContent = lines.join("\n");
    this.tooltip.style.display = "block";

    // Position tooltip near cursor
    const tx = e.clientX + 12;
    const ty = e.clientY + 12;
    this.tooltip.style.left = tx + "px";
    this.tooltip.style.top = ty + "px";

    // Keep tooltip on screen
    const tr = this.tooltip.getBoundingClientRect();
    if (tr.right > window.innerWidth) {
      this.tooltip.style.left = e.clientX - tr.width - 12 + "px";
    }
    if (tr.bottom > window.innerHeight) {
      this.tooltip.style.top = e.clientY - tr.height - 12 + "px";
    }
  }

  private hideTooltip(): void {
    this.tooltip.style.display = "none";
  }
}
