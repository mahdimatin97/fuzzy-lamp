// C ABI of the engine. This is the boundary used by the WebAssembly build (AudioWorklet host)
// and by any other host (Node tests, native apps). Handles are opaque pointers.
#pragma once

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

int hdj_protocol_version(void);

void *hdj_create(double sampleRate);
void hdj_destroy(void *engine);
double hdj_sample_rate(void *engine);

// Renders `frames` (<= hdj_max_block()) frames into the engine-owned output buffers.
void hdj_render(void *engine, int frames);
int hdj_max_block(void);
int hdj_output_channels(void);
float *hdj_output(void *engine, int channel);

// Track upload: create, fill the planar channel buffers, then hand to a deck.
void *hdj_track_create(double frames, double sampleRate);
float *hdj_track_channel(void *track, int channel);
void hdj_track_destroy(void *track);                       // only for tracks never loaded
void hdj_deck_load(void *engine, int deck, void *track);  // engine takes ownership

void hdj_deck_command(void *engine, int deck, int cmd, double a, double b, double c);
double hdj_deck_query(void *engine, int deck, int what, int index);
void hdj_mixer_command(void *engine, int cmd, int channel, double value);
double hdj_mixer_query(void *engine, int what, int channel);

// Automation (see Automation.h): param = automatable MixerCommand id, frames on the engine
// clock (hdj_engine_frame). curve: 0 linear, 1 S-curve, 2 step. Returns 1 when scheduled.
int hdj_automation_add(void *engine, int param, int channel, double startFrame, double endFrame, double v0,
                       double v1, int curve);
// param < 0 cancels everything; param 0 cancels all params of `channel` (and globals).
void hdj_automation_cancel(void *engine, int param, int channel);
double hdj_engine_frame(void *engine);

// Scheduled deck command (protocol DeckCommand) at an engine frame; sample-accurate.
int hdj_event_add(void *engine, double frame, int deck, int cmd, double a, double b, double c);
void hdj_events_cancel(void *engine);
// Preview clip storage: returns planar float storage [L x frames][R x frames] to fill.
float *hdj_preview_alloc(void *engine, int frames);

// Stems for the track loaded on a deck: allocate, fill the int16 planar buffers (16-bit PCM),
// then send DeckCommand StemsAttached. Stem order: vocals, drums, bass, other.
int hdj_deck_stems_alloc(void *engine, int deck);
int16_t *hdj_deck_stem_channel(void *engine, int deck, int stem, int channel);
double hdj_deck_frames(void *engine, int deck);

// Generic scratch allocation for hosts (e.g. passing arrays).
void *hdj_alloc(int bytes);
void hdj_free(void *p);

#ifdef __cplusplus
}
#endif
