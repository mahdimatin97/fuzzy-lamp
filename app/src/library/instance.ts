// The app's library instance and its wiring to the engine (analysis cache, settings, history).
import { engine, fileKey } from '../engine/EngineClient.ts';
import { hooks } from '../state/uiState.ts';
import { openDb } from './db.ts';
import { Library } from './library.ts';
import { applySettingsToEngine, autosaveSettings, restoreSettings, type AppSettings } from './settings.ts';

export const library = new Library();

export async function initLibrary(): Promise<void> {
  try {
    const db = await openDb();
    await library.init(db, (f) => engine.analyzeFile(f));
    engine.setAnalysisStore(library.analysisStore());
    const settings = await library.loadSettings<AppSettings>();
    restoreSettings(settings);
    if (settings?.audio.sampleRate) engine.store.set({ requestedSampleRate: settings.audio.sampleRate });
    // apply audio preferences once the engine runs
    let applied = false;
    engine.store.subscribe(() => {
      if (!applied && engine.store.get().status === 'running') {
        applied = true;
        applySettingsToEngine(settings);
      }
    });
    autosaveSettings(library);
  } catch (err) {
    library.store.set({ ready: true, error: `library storage unavailable: ${err instanceof Error ? err.message : String(err)}` });
  }

  // files loaded on a deck from anywhere (drag & drop, LOAD button) join the library
  hooks.onFileLoaded = (file) => void library.importFiles([file]);
  hooks.fileForTrack = (id) => library.getFile(id);

  // play history: a track counts as played when its deck starts playing it
  const counted = [-1, -1];
  const wasPlaying = [false, false];
  engine.store.subscribe(() => {
    const st = engine.store.get();
    st.telemetry.decks.forEach((d, i) => {
      const info = st.decks[i];
      if (d.playing && !wasPlaying[i] && info.file && counted[i] !== info.loadId) {
        counted[i] = info.loadId;
        const id = fileKey(info.file);
        if (library.find(id)) void library.recordPlay(id, i);
      }
      wasPlaying[i] = d.playing;
    });
  });
}
