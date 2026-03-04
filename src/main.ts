import type { TraceData } from "./types";
import { ScrubberState } from "./compute";
import { Timeline } from "./timeline";
import { Flamegraph } from "./flamegraph";
import { humanFileSize } from "./format";

const loadScreen = document.getElementById("load-screen")!;
const loadForm = document.getElementById("load-form") as HTMLFormElement;
const tracePathInput = document.getElementById("trace-path") as HTMLInputElement;
const loadError = document.getElementById("load-error")!;
const loadingSpinner = document.getElementById("loading-spinner")!;

const appDiv = document.getElementById("app")!;
const metadataSpan = document.getElementById("metadata")!;
const snapshotInfo = document.getElementById("snapshot-info")!;
const timelineCanvas = document.getElementById(
  "timeline-canvas"
) as HTMLCanvasElement;
const flamegraphCanvas = document.getElementById(
  "flamegraph-canvas"
) as HTMLCanvasElement;
const flamegraphContainer = document.getElementById("flamegraph-container")!;
const tooltip = document.getElementById("tooltip")!;

loadForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const path = tracePathInput.value.trim();
  if (!path) return;

  loadError.style.display = "none";
  const isUrl = /^https?:\/\//i.test(path);
  loadingSpinner.textContent = isUrl
    ? "Downloading and processing trace..."
    : "Loading trace...";
  loadingSpinner.style.display = "block";

  try {
    const resp = await fetch("/api/load", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path }),
    });

    if (!resp.ok) {
      const detail = await resp.json().catch(() => ({ detail: resp.statusText }));
      throw new Error(detail.detail || resp.statusText);
    }

    const data: TraceData = await resp.json();
    initApp(data);
  } catch (err: any) {
    loadError.textContent = err.message || "Failed to load trace";
    loadError.style.display = "block";
    loadingSpinner.style.display = "none";
  }
});

function initApp(data: TraceData): void {
  loadScreen.style.display = "none";
  appDiv.style.display = "flex";

  // Display metadata
  const meta = data.metadata;
  metadataSpan.textContent = `${meta.command_line} | ${humanFileSize(meta.peak_memory)} peak | ${meta.num_snapshots} snapshots`;

  // Initialize compute state
  const state = new ScrubberState(data);

  // Initialize timeline
  const timeline = new Timeline(timelineCanvas, data.snapshots, (snapshotIdx) => {
    state.seekTo(snapshotIdx);
    flamegraph.update(state.values, state.nAllocs);
    updateSnapshotInfo(data, snapshotIdx, state.values[0]);
  });

  // Set initial position to last snapshot
  const initialSnapshot = Math.max(0, data.snapshots.length - 1);
  state.seekTo(initialSnapshot);
  timeline.setScrubber(initialSnapshot);

  // Initialize flamegraph
  const flamegraph = new Flamegraph(
    flamegraphCanvas,
    flamegraphContainer,
    tooltip,
    data,
    state.values,
    state.nAllocs
  );

  updateSnapshotInfo(data, initialSnapshot, state.values[0]);
}

function updateSnapshotInfo(
  data: TraceData,
  snapshotIdx: number,
  totalBytes: number
): void {
  const snap = data.snapshots[snapshotIdx];
  const time = snap ? new Date(snap[0]).toLocaleTimeString() : "?";
  snapshotInfo.textContent = `Snapshot ${snapshotIdx}/${data.metadata.num_snapshots} | ${time} | ${humanFileSize(totalBytes)} tracked`;
}
