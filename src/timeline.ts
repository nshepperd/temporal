import { humanFileSize } from "./format";

/**
 * Canvas-based memory timeline with a draggable scrubber.
 * Displays RSS and heap size over time with a vertical line scrubber.
 */
export class Timeline {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private snapshots: [number, number, number][];
  private scrubberPos = 0; // snapshot index
  private dragging = false;
  private onScrub: (snapshotIdx: number) => void;
  private animFrameId = 0;
  private showRss = true;

  // Precomputed layout
  private padLeft = 60;
  private padRight = 16;
  private padTop = 12;
  private padBottom = 24;
  private maxRss = 0;
  private maxHeap = 0;
  private maxY = 0;

  constructor(
    canvas: HTMLCanvasElement,
    snapshots: [number, number, number][],
    onScrub: (snapshotIdx: number) => void
  ) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d")!;
    this.snapshots = snapshots;
    this.onScrub = onScrub;

    for (const [, rss, heap] of snapshots) {
      if (rss > this.maxRss) this.maxRss = rss;
      if (heap > this.maxHeap) this.maxHeap = heap;
    }
    this.recalcMaxY();

    this.resize();
    window.addEventListener("resize", () => this.resize());

    canvas.addEventListener("mousedown", (e) => this.onMouseDown(e));
    canvas.addEventListener("click", (e) => this.onClickLegend(e));
    window.addEventListener("mousemove", (e) => this.onMouseMove(e));
    window.addEventListener("mouseup", () => this.onMouseUp());
  }

  private resize(): void {
    const rect = this.canvas.parentElement!.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = rect.width * dpr;
    this.canvas.height = rect.height * dpr;
    this.canvas.style.width = rect.width + "px";
    this.canvas.style.height = rect.height + "px";
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.draw();
  }

  get scrubberIndex(): number {
    return this.scrubberPos;
  }

  setScrubber(idx: number): void {
    this.scrubberPos = Math.max(0, Math.min(idx, this.snapshots.length - 1));
    this.draw();
  }

  private xForIndex(idx: number): number {
    const w = this.displayWidth();
    const n = this.snapshots.length - 1;
    if (n <= 0) return this.padLeft;
    return this.padLeft + (idx / n) * w;
  }

  private indexForX(px: number): number {
    const w = this.displayWidth();
    const n = this.snapshots.length - 1;
    if (n <= 0) return 0;
    const ratio = (px - this.padLeft) / w;
    return Math.round(Math.max(0, Math.min(1, ratio)) * n);
  }

  private displayWidth(): number {
    const rect = this.canvas.getBoundingClientRect();
    return rect.width - this.padLeft - this.padRight;
  }

  private displayHeight(): number {
    const rect = this.canvas.getBoundingClientRect();
    return rect.height - this.padTop - this.padBottom;
  }

  private recalcMaxY(): void {
    this.maxY = this.showRss
      ? Math.max(this.maxRss, this.maxHeap)
      : this.maxHeap;
  }

  // Legend hit regions (set during draw)
  private rssLegendRect = { x: 0, y: 0, w: 0, h: 0 };

  private yForValue(val: number): number {
    if (this.maxY === 0) return this.padTop + this.displayHeight();
    return this.padTop + this.displayHeight() * (1 - val / this.maxY);
  }

  draw(): void {
    const rect = this.canvas.getBoundingClientRect();
    const w = rect.width;
    const h = rect.height;
    const ctx = this.ctx;

    ctx.clearRect(0, 0, w, h);

    const snaps = this.snapshots;
    if (snaps.length === 0) return;

    // Draw filled area for heap
    ctx.beginPath();
    ctx.moveTo(this.xForIndex(0), this.yForValue(0));
    for (let i = 0; i < snaps.length; i++) {
      ctx.lineTo(this.xForIndex(i), this.yForValue(snaps[i][2]));
    }
    ctx.lineTo(this.xForIndex(snaps.length - 1), this.yForValue(0));
    ctx.closePath();
    ctx.fillStyle = "rgba(100, 200, 150, 0.3)";
    ctx.fill();

    // Heap line
    ctx.beginPath();
    for (let i = 0; i < snaps.length; i++) {
      const x = this.xForIndex(i);
      const y = this.yForValue(snaps[i][2]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = "#64c896";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // RSS line (conditional)
    if (this.showRss) {
      ctx.beginPath();
      for (let i = 0; i < snaps.length; i++) {
        const x = this.xForIndex(i);
        const y = this.yForValue(snaps[i][1]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = "#a0c4ff";
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    // Y-axis labels
    ctx.fillStyle = "#888";
    ctx.font = "10px monospace";
    ctx.textAlign = "right";
    const ticks = 4;
    for (let i = 0; i <= ticks; i++) {
      const val = (this.maxY / ticks) * i;
      const y = this.yForValue(val);
      ctx.fillText(humanFileSize(val), this.padLeft - 6, y + 3);
      // Gridline
      ctx.beginPath();
      ctx.moveTo(this.padLeft, y);
      ctx.lineTo(w - this.padRight, y);
      ctx.strokeStyle = "rgba(255,255,255,0.05)";
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // Legend (RSS is clickable to toggle)
    ctx.textAlign = "left";
    ctx.font = "10px monospace";
    const rssX = this.padLeft + 4;
    const rssY = this.padTop + 10;
    ctx.fillStyle = this.showRss ? "#a0c4ff" : "#555";
    ctx.fillText(this.showRss ? "RSS" : "RSS (off)", rssX, rssY);
    const rssTextWidth = ctx.measureText(this.showRss ? "RSS" : "RSS (off)").width;
    this.rssLegendRect = { x: rssX - 2, y: rssY - 10, w: rssTextWidth + 4, h: 14 };
    ctx.fillStyle = "#64c896";
    ctx.fillText("Heap", rssX + rssTextWidth + 12, rssY);

    // Scrubber line
    const sx = this.xForIndex(this.scrubberPos);
    ctx.beginPath();
    ctx.moveTo(sx, this.padTop);
    ctx.lineTo(sx, this.padTop + this.displayHeight());
    ctx.strokeStyle = "#ff6b6b";
    ctx.lineWidth = 2;
    ctx.stroke();

    // Scrubber handle
    ctx.beginPath();
    ctx.arc(sx, this.padTop, 5, 0, Math.PI * 2);
    ctx.fillStyle = "#ff6b6b";
    ctx.fill();
  }

  private onClickLegend(e: MouseEvent): void {
    const rect = this.canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const r = this.rssLegendRect;
    if (mx >= r.x && mx <= r.x + r.w && my >= r.y && my <= r.y + r.h) {
      this.showRss = !this.showRss;
      this.recalcMaxY();
      this.draw();
    }
  }

  private onMouseDown(e: MouseEvent): void {
    this.dragging = true;
    this.updateScrubberFromMouse(e);
  }

  private onMouseMove(e: MouseEvent): void {
    if (!this.dragging) return;
    if (this.animFrameId) return; // throttle
    this.animFrameId = requestAnimationFrame(() => {
      this.animFrameId = 0;
      this.updateScrubberFromMouse(e);
    });
  }

  private onMouseUp(): void {
    this.dragging = false;
  }

  private updateScrubberFromMouse(e: MouseEvent): void {
    const rect = this.canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const idx = this.indexForX(px);
    if (idx !== this.scrubberPos) {
      this.scrubberPos = idx;
      this.draw();
      this.onScrub(idx);
    }
  }
}
