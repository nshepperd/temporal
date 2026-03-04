"""FastAPI backend that reads memray trace files and serves processed JSON."""

import linecache
import logging
import sys
import tempfile
from collections import defaultdict
from pathlib import Path
from typing import Dict, List, Optional, Tuple, Any
from urllib.parse import urlparse

import httpx
import orjson
from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel

import memray
from memray.reporters.frame_tools import (
    StackFrame,
    is_cpython_internal,
    is_frame_from_import_system,
    is_frame_interesting,
)

logger = logging.getLogger(__name__)

app = FastAPI()


class LoadRequest(BaseModel):
    path: str  # local file path or URL


class StringRegistry:
    """Deduplicates strings and maps them to integer indices."""

    def __init__(self) -> None:
        self.strings: List[str] = []
        self._index_by_string: Dict[str, int] = {}

    def register(self, string: str) -> int:
        idx = self._index_by_string.setdefault(string, len(self.strings))
        if idx == len(self.strings):
            self.strings.append(string)
        return idx


def format_thread_name(record: Any) -> str:
    tid = record.tid
    name = record.thread_name
    if name:
        return f"0x{tid:X} ({name})"
    return f"0x{tid:X}"


MAX_STACKS = int(sys.getrecursionlimit() // 2.5)


def process_trace(path: str) -> dict:
    """Read a memray trace file and produce the JSON data structure for the frontend."""
    reader = memray.FileReader(path)

    if reader.metadata.file_format != memray.FileFormat.ALL_ALLOCATIONS:
        raise HTTPException(
            status_code=400,
            detail="Only ALL_ALLOCATIONS format is supported. "
            f"Got: {reader.metadata.file_format}",
        )

    # Collect memory snapshots
    snapshots = [
        [snap.time, snap.rss, snap.heap] for snap in reader.get_memory_snapshots()
    ]
    num_snapshots = len(snapshots)

    # Build flamegraph tree from temporal allocation records
    # Adapted from FlameGraphReporter._from_any_snapshot in flamegraph.py

    # Root node
    frames: List[dict] = [
        {
            "name": "<root>",
            "location": ("<tracker>", "memray", 0),
            "children": [],
            "thread_id": "0x0",
            "interesting": True,
            "import_system": False,
        }
    ]

    NodeKey = Tuple[int, StackFrame, str]
    node_index_by_key: Dict[NodeKey, int] = {}

    # Snapshot-indexed event lists
    # +1 because allocatedBeforeSnapshot can equal num_snapshots (allocated after last snapshot)
    max_snapshot = num_snapshots + 1
    alloc_events: List[List[List[int]]] = [[] for _ in range(max_snapshot)]
    dealloc_events: List[List[List[int]]] = [[] for _ in range(max_snapshot)]

    native_traces = reader.metadata.has_native_traces
    print(f"[DEBUG] has_native_traces={native_traces}")
    temporal_records = reader.get_temporal_allocation_records(merge_threads=True)

    num_records = 0
    for record in temporal_records:
        thread_name = format_thread_name(record)
        if native_traces:
            try:
                stack = tuple(record.hybrid_stack_trace())
            except AssertionError:
                stack = record.stack_trace()
        else:
            stack = record.stack_trace()
        if num_records < 3:
            print(f"[DEBUG] record #{num_records}: stack has {len(stack)} frames, "
                  f"native_stack_id={record.native_stack_id}")
            for i, frame in enumerate(stack):
                print(f"[DEBUG]   frame[{i}]: {frame}")
            # if len(stack) > 5:
            #     print(f"[DEBUG]   ... ({len(stack) - 5} more frames)")
        num_records += 1

        # Walk the stack bottom-up (reversed) to build/extend the tree
        current_frame_id = 0
        current_frame = frames[0]
        num_skipped = 0
        is_import_system = False

        for index, stack_frame in enumerate(reversed(stack)):
            node_key = (current_frame_id, stack_frame, thread_name)
            if node_key not in node_index_by_key:
                if is_cpython_internal(stack_frame):
                    num_skipped += 1
                    continue

                if not is_import_system:
                    is_import_system = is_frame_from_import_system(stack_frame)

                function, filename, lineno = stack_frame
                name = linecache.getline(filename, lineno) or (
                    f"{function} at {filename}:{lineno}"
                )

                new_node_id = len(frames)
                node_index_by_key[node_key] = new_node_id
                current_frame["children"].append(new_node_id)
                frames.append(
                    {
                        "name": name,
                        "location": (
                            function,
                            filename,
                            lineno,
                        ),
                        "children": [],
                        "thread_id": thread_name,
                        "interesting": (
                            is_frame_interesting(stack_frame)
                            and not is_frame_from_import_system(stack_frame)
                        ),
                        "import_system": is_import_system,
                    }
                )

            current_frame_id = node_index_by_key[node_key]
            current_frame = frames[current_frame_id]
            is_import_system = current_frame["import_system"]

            if index - num_skipped > MAX_STACKS:
                current_frame["name"] = "<STACK TOO DEEP>"
                current_frame["location"] = ("...", "...", 0)
                break

        # Bucket intervals into alloc/dealloc event lists
        leaf_node_idx = current_frame_id
        for interval in record.intervals:
            alloc_s = interval.allocated_before_snapshot
            if alloc_s < max_snapshot:
                alloc_events[alloc_s].append(
                    [leaf_node_idx, interval.n_allocations, interval.n_bytes]
                )
            dealloc_s = interval.deallocated_before_snapshot
            if dealloc_s is not None and dealloc_s < max_snapshot:
                dealloc_events[dealloc_s].append(
                    [leaf_node_idx, interval.n_allocations, interval.n_bytes]
                )

    meta = reader.metadata
    reader.close()

    # Pack nodes as struct-of-arrays with string interning
    all_strings = StringRegistry()
    nodes: Dict[str, list] = defaultdict(list)

    for frame in frames:
        nodes["name"].append(all_strings.register(frame["name"]))
        nodes["function"].append(all_strings.register(frame["location"][0]))
        nodes["filename"].append(all_strings.register(frame["location"][1]))
        nodes["lineno"].append(frame["location"][2])
        nodes["children"].append(frame["children"])
        nodes["thread_id"].append(all_strings.register(frame["thread_id"]))
        nodes["interesting"].append(int(frame["interesting"]))
        nodes["import_system"].append(int(frame["import_system"]))

    # Compute parent array
    num_nodes = len(frames)
    parent: List[Optional[int]] = [None] * num_nodes
    for i, children in enumerate(nodes["children"]):
        for child_idx in children:
            parent[child_idx] = i

    # Sort each node's children alphabetically by name for stable flamegraph positioning
    strings = all_strings.strings
    name_indices = nodes["name"]
    for i in range(num_nodes):
        children = nodes["children"][i]
        children.sort(key=lambda c: strings[name_indices[c]])

    # Build metadata
    metadata = {
        "command_line": meta.command_line,
        "start_time": meta.start_time.isoformat(),
        "end_time": meta.end_time.isoformat(),
        "total_allocations": meta.total_allocations,
        "peak_memory": meta.peak_memory,
        "num_snapshots": num_snapshots,
    }

    return {
        "strings": strings,
        "nodes": dict(nodes),
        "allocEvents": alloc_events,
        "deallocEvents": dealloc_events,
        "snapshots": snapshots,
        "parent": parent,
        "metadata": metadata,
    }


def _is_url(path: str) -> bool:
    parsed = urlparse(path)
    return parsed.scheme in ("http", "https")


def _download_to_temp(url: str) -> str:
    """Download a URL to a temporary file and return its path."""
    try:
        with httpx.Client(follow_redirects=True, timeout=120) as client:
            with client.stream("GET", url) as resp:
                resp.raise_for_status()
                suffix = Path(urlparse(url).path).suffix or ".bin"
                tmp = tempfile.NamedTemporaryFile(
                    delete=False, suffix=suffix, prefix="memray_"
                )
                for chunk in resp.iter_bytes(chunk_size=1024 * 1024):
                    tmp.write(chunk)
                tmp.close()
                return tmp.name
    except httpx.HTTPStatusError as e:
        raise HTTPException(
            status_code=400,
            detail=f"Failed to download URL: {e.response.status_code} {e.response.reason_phrase}",
        )
    except httpx.RequestError as e:
        raise HTTPException(
            status_code=400, detail=f"Failed to download URL: {e}"
        )


@app.post("/api/load")
async def load_trace(req: LoadRequest):
    path = req.path
    tmp_path: Optional[str] = None

    if _is_url(path):
        tmp_path = _download_to_temp(path)
        path = tmp_path
    elif not Path(path).exists():
        raise HTTPException(status_code=404, detail=f"File not found: {path}")

    try:
        data = process_trace(path)
    except Exception:
        logger.exception("Failed to process trace: %s", path)
        raise
    finally:
        if tmp_path:
            Path(tmp_path).unlink(missing_ok=True)

    json_bytes = orjson.dumps(data)
    return Response(content=json_bytes, media_type="application/json")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=8000)
