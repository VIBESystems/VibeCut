import type { ComponentType } from 'react';
import type { SceneViewer } from '../../viewer/SceneViewer';
import type { ModelService } from '../services/modelService';

/**
 * Registro degli strumenti del pannello laterale.
 *
 * Ogni fase successiva aggiunge il proprio strumento (es. taglio lungo un
 * percorso) registrando un oggetto `ToolDefinition`, senza modificare il layout.
 * In Fase 1 è registrato solo lo strumento di selezione.
 */
export interface ToolContext {
  viewer: SceneViewer;
  models: ModelService;
}

export interface ToolDefinition {
  id: string;
  label: string;
  /** testo d'aiuto mostrato nel pannello quando lo strumento è attivo */
  hint: string;
  icon: ComponentType<{ size?: number }>;
  /** opzioni specifiche dello strumento (facoltativo) */
  Panel?: ComponentType<{ ctx: ToolContext }>;
  activate?(ctx: ToolContext): void;
  deactivate?(ctx: ToolContext): void;
  /** annulla/ripeti locali dello strumento (es. punti di un percorso): true = gestito */
  undo?(): boolean;
  redo?(): boolean;
}

const tools: ToolDefinition[] = [];

export function registerTool(t: ToolDefinition) {
  if (tools.some((x) => x.id === t.id)) throw new Error(`Strumento già registrato: ${t.id}`);
  tools.push(t);
}

export function getTools(): readonly ToolDefinition[] {
  return tools;
}

export function getTool(id: string): ToolDefinition | undefined {
  return tools.find((t) => t.id === id);
}
