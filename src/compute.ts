import type { TraceData } from "./types";

/**
 * Maintains per-node accumulator values and supports efficient incremental
 * scrubbing via snapshot-indexed event lists.
 *
 * When the scrubber moves from snapshot S to S+1, only the delta events at
 * that snapshot are applied (O(events * depth) per step). For large jumps,
 * values are recomputed from scratch.
 */
export class ScrubberState {
  currentSnapshot = -1;
  values: Float64Array;
  nAllocs: Float64Array;

  private allocEvents: [number, number, number][][];
  private deallocEvents: [number, number, number][][];
  private parent: (number | null)[];
  private maxSnapshot: number;

  constructor(data: TraceData) {
    const numNodes = data.nodes.name.length;
    this.values = new Float64Array(numNodes);
    this.nAllocs = new Float64Array(numNodes);
    this.allocEvents = data.allocEvents;
    this.deallocEvents = data.deallocEvents;
    this.parent = data.parent;
    this.maxSnapshot = data.allocEvents.length - 1;
  }

  seekTo(target: number): void {
    target = Math.max(0, Math.min(target, this.maxSnapshot));

    if (this.currentSnapshot === -1) {
      this.recomputeFromScratch(target);
    } else if (target === this.currentSnapshot) {
      return;
    } else {
      const delta = Math.abs(target - this.currentSnapshot);
      // For large jumps, recompute is faster than stepping
      if (delta > this.maxSnapshot / 4 && delta > 100) {
        this.recomputeFromScratch(target);
      } else if (target > this.currentSnapshot) {
        this.stepForward(this.currentSnapshot, target);
      } else {
        this.stepBackward(this.currentSnapshot, target);
      }
    }
    this.currentSnapshot = target;
  }

  private recomputeFromScratch(target: number): void {
    this.values.fill(0);
    this.nAllocs.fill(0);
    for (let s = 0; s <= target; s++) {
      const allocs = this.allocEvents[s];
      if (allocs) {
        for (let i = 0; i < allocs.length; i++) {
          this.propagateUp(allocs[i][0], allocs[i][2], allocs[i][1]);
        }
      }
      const deallocs = this.deallocEvents[s];
      if (deallocs) {
        for (let i = 0; i < deallocs.length; i++) {
          this.propagateUp(deallocs[i][0], -deallocs[i][2], -deallocs[i][1]);
        }
      }
    }
  }

  private stepForward(from: number, to: number): void {
    for (let s = from + 1; s <= to; s++) {
      const allocs = this.allocEvents[s];
      if (allocs) {
        for (let i = 0; i < allocs.length; i++) {
          this.propagateUp(allocs[i][0], allocs[i][2], allocs[i][1]);
        }
      }
      const deallocs = this.deallocEvents[s];
      if (deallocs) {
        for (let i = 0; i < deallocs.length; i++) {
          this.propagateUp(deallocs[i][0], -deallocs[i][2], -deallocs[i][1]);
        }
      }
    }
  }

  private stepBackward(from: number, to: number): void {
    for (let s = from; s > to; s--) {
      // Undo: reverse the alloc events (subtract) and dealloc events (add back)
      const allocs = this.allocEvents[s];
      if (allocs) {
        for (let i = 0; i < allocs.length; i++) {
          this.propagateUp(allocs[i][0], -allocs[i][2], -allocs[i][1]);
        }
      }
      const deallocs = this.deallocEvents[s];
      if (deallocs) {
        for (let i = 0; i < deallocs.length; i++) {
          this.propagateUp(deallocs[i][0], deallocs[i][2], deallocs[i][1]);
        }
      }
    }
  }

  private propagateUp(
    nodeIdx: number,
    deltaBytes: number,
    deltaCount: number
  ): void {
    let idx: number | null = nodeIdx;
    while (idx !== null) {
      this.values[idx] += deltaBytes;
      this.nAllocs[idx] += deltaCount;
      idx = this.parent[idx];
    }
  }
}
