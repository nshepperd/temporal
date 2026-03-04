// Color by file extension, matching memray's existing scheme
export function colorForFilename(filename: string): string {
  const dot = filename.lastIndexOf(".");
  const ext = dot >= 0 ? filename.substring(dot + 1) : "";
  if (ext === "py") return "#b3e2cd";
  if (ext === "c" || ext === "cpp" || ext === "h") return "#cbd5e8";
  return "#f4cae4";
}

// Slightly darker version for hover/highlight
export function highlightColor(): string {
  return "#ffb347";
}
