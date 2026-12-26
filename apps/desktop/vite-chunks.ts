/**
 * Extracts the resolved package name from a Vite module id inside `node_modules`.
 * Uses the last `/node_modules/` segment so pnpm's `.pnpm/<pkg>_<peers>/` prefix
 * does not leak peer dependency names into chunk matching.
 */
export function getNodeModulePackageName(id: string): string | null {
  const normalized = id.replace(/\\/g, "/");
  const marker = "/node_modules/";
  const idx = normalized.lastIndexOf(marker);
  if (idx === -1) return null;
  const rest = normalized.slice(idx + marker.length);
  const parts = rest.split("/");
  if (parts[0]?.startsWith("@") && parts.length >= 2) {
    return `${parts[0]}/${parts[1]}`;
  }
  return parts[0] || null;
}

/**
 * Maps third-party packages to stable vendor chunks without creating circular
 * ES module dependencies between React and UI/virtualization libraries.
 */
export function resolveManualChunk(id: string): string | undefined {
  const pkg = getNodeModulePackageName(id);
  if (!pkg) return undefined;
  if (pkg === "react" || pkg === "react-dom" || pkg === "scheduler") {
    return "vendor-react";
  }
  if (pkg === "lucide-react") {
    return "vendor-icons";
  }
  if (pkg === "zod") {
    return "vendor-zod";
  }
  if (pkg.startsWith("@tanstack/")) {
    return "vendor-virtual";
  }
  if (pkg === "radix-ui" || pkg.startsWith("@radix-ui/") || pkg === "vaul") {
    return "vendor-ui";
  }
  return undefined;
}
