import { IconSelect } from '../components/icons';
import { registerTool } from './registry';

registerTool({
  id: 'select',
  label: 'Seleziona',
  hint: 'Click su un componente per selezionarlo; Shift/⌘+click per la selezione multipla; click sullo sfondo per deselezionare.',
  icon: IconSelect,
});
