import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { engine } from './engine/EngineClient.ts';
import { ui } from './state/uiState.ts';
import { smart } from './ai/smartDj.ts';
import { initLibrary, library } from './library/instance.ts';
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
void initLibrary();
