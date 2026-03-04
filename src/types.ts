export interface TraceData {
  strings: string[];
  nodes: {
    name: number[];
    function: number[];
    filename: number[];
    lineno: number[];
    children: number[][];
    thread_id: number[];
    interesting: number[];
    import_system: number[];
  };
  allocEvents: [number, number, number][][];
  deallocEvents: [number, number, number][][];
  snapshots: [number, number, number][];
  parent: (number | null)[];
  metadata: {
    command_line: string;
    start_time: string;
    end_time: string;
    total_allocations: number;
    peak_memory: number;
    num_snapshots: number;
  };
}
