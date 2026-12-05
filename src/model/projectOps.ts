import { registerOperation } from './operations';
import { collectGarbage, deleteProject, listProjects, loadProject, renameProject, saveProject, storageInfo } from './projectDb';

/** Operazioni sui progetti locali (Fase 9): eseguite nel worker, che possiede le geometrie. */
declare module './operations' {
  interface OperationRegistry {
    projectSave: { type: 'projectSave'; id: string; name: string; state: unknown; geometryIds: string[]; components: number; appVersion: string };
    projectLoad: { type: 'projectLoad'; id: string };
    projectList: { type: 'projectList' };
    projectRename: { type: 'projectRename'; id: string; name: string };
    projectDelete: { type: 'projectDelete'; id: string };
    projectStorage: { type: 'projectStorage' };
  }
}

registerOperation('projectSave', async (req, { store, progress }) => {
  progress('Salvataggio nel browser (IndexedDB)');
  const r = await saveProject(store, req);
  return { geometries: [], data: { ...r } };
});

registerOperation('projectLoad', async (req, { store, progress }) => {
  progress('Apertura del progetto');
  const r = await loadProject(store, req.id);
  return { geometries: [], data: { record: r.record, geometryInfo: r.geometryInfo } };
});

registerOperation('projectList', async () => ({ geometries: [], data: { projects: await listProjects() } }));

registerOperation('projectRename', async (req) => {
  await renameProject(req.id, req.name);
  return { geometries: [], data: {} };
});

registerOperation('projectDelete', async (req) => ({ geometries: [], data: await deleteProject(req.id) }));

registerOperation('projectStorage', async () => {
  await collectGarbage();
  return { geometries: [], data: await storageInfo() };
});
