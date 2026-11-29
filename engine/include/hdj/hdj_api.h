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

// Generic scratch allocation for hosts (e.g. passing arrays).
void *hdj_alloc(int bytes);
void hdj_free(void *p);

#ifdef __cplusplus
}
#endif
