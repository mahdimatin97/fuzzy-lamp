import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { engine } from './engine/EngineClient.ts';
import { ui } from './state/uiState.ts';
import { smart, smartActions } from './ai/smartDj.ts';
import { analyzeBeats } from './analysis/beats.ts';
import { detectKey } from './analysis/key.ts';
import { analyzeStructure } from './analysis/structure.ts';
import { initLibrary, library } from './library/instance.ts';
import { initPwa } from './pwa.ts';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Exposed for diagnostics and automated end-to-end tests.
(window as unknown as { hdj: typeof engine }).hdj = engine;
(window as unknown as { hdjUi: typeof ui }).hdjUi = ui;
(window as unknown as { hdjSmart: typeof smart }).hdjSmart = smart;
(window as unknown as { hdjLibrary: typeof library }).hdjLibrary = library;
(window as unknown as Record<string, unknown>).hdjSmartActions = smartActions;
(window as unknown as Record<string, unknown>).hdjAnalysis = { analyzeBeats, detectKey, analyzeStructure };
void initLibrary();
initPwa();
