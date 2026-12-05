import { createContext, useContext } from 'react';
import type { SceneViewer } from '../viewer/SceneViewer';
import type { ModelService } from './services/modelService';
import type { ProjectService } from './services/projectService';

export interface AppServices {
  viewer: SceneViewer;
  models: ModelService;
  projects: ProjectService;
  openProjects: () => void;
  openAbout: () => void;
  openGuide: () => void;
  openImportDialog: () => void;
  requestNew: () => void;
  openExport: () => void;
}

export const AppContext = createContext<AppServices | null>(null);

/** Servizi disponibili solo dopo il montaggio del viewer (null prima). */
export function useServices(): AppServices | null {
  return useContext(AppContext);
}
