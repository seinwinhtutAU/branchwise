import { ElectronAPI } from "@electron-toolkit/preload";

export interface BranchWiseApi {
  platform: NodeJS.Platform;
  isMac: boolean;
  isWindows: boolean;
  updateTitleBarOverlay: (options: { color: string; symbolColor: string }) => void;
  onMenuAction: (
    callback: (action: "open-settings" | "toggle-sidebar") => void,
  ) => () => void;
  getVersion: () => Promise<string>;
  checkForUpdates: () => Promise<{
    status: string;
    version?: string;
    currentVersion?: string;
    updateVersion?: string;
    message?: string;
  }>;
  restartAndInstall: () => void;
  savePdf: (defaultFilename?: string) => Promise<{
    success: boolean;
    filePath?: string;
    cancelled?: boolean;
    error?: string;
  }>;
}

declare global {
  interface Window {
    electron?: ElectronAPI;
    api?: BranchWiseApi;
  }
}

