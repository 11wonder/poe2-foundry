import { PlatformProvider } from './platform/PlatformProvider.js';
import { WorkbenchShell } from './components/WorkbenchShell.js';

export function App() {
  return (
    <PlatformProvider>
      <WorkbenchShell />
    </PlatformProvider>
  );
}
