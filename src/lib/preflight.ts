export interface PreflightIssue {
  severity: "warning" | "error";
  message: string;
  suggestedOrientation?: "landscape" | "portrait";
}

export interface PreflightResult {
  passed: boolean;
  issues: PreflightIssue[];
}

export function validatePrintPreflight(params: {
  fileName: string;
  fileSizeBytes: number;
  maxFileSizeMb: number;
  orientation: "portrait" | "landscape" | "auto";
  aspectRatio?: number;
  isPassportPhoto?: boolean;
}): PreflightResult {
  const issues: PreflightIssue[] = [];
  const ext = (params.fileName.split(".").pop() || "").toLowerCase();
  const maxBytes = params.maxFileSizeMb * 1024 * 1024;

  if (params.fileSizeBytes > maxBytes) {
    issues.push({ severity: "error", message: `File exceeds ${params.maxFileSizeMb} MB shop limit.` });
  }

  const isWideFormat = ["xls", "xlsx", "csv", "ppt", "pptx"].includes(ext);
  const wideRatio = (params.aspectRatio ?? 1) > 1.28 || isWideFormat;
  if (wideRatio && params.orientation === "portrait" && !params.isPassportPhoto) {
    issues.push({
      severity: "warning",
      message: `Wide ${ext.toUpperCase()} content in Portrait may clip margins. Switch to Landscape.`,
      suggestedOrientation: "landscape",
    });
  }

  return { passed: issues.every((i) => i.severity !== "error"), issues };
}
