/*
 * The device's app engine (brick_app.c) and painter (brick_paint.c) as a WebAssembly module, for the bot server's try of an
 * app before it is kept (apps contract, A10). Built by build.sh from the device's own sources: this file only gives them
 * memory, a made-up person's readings and a few calls. The module has no files, network or clock of its own, and the host
 * ends it by ending the thread it runs in.
 */
#include <math.h>
#include <stdlib.h>
#include <string.h>

#include "brick_app.h"
#include "brick_paint.h"

#define EXPORT(name) __attribute__((export_name(#name))) name

/* What the made-up person does in one picture, besides fingers and tilt (tryWorker.cjs has the same) */
enum { SPIN = 1, SHAKE = 2, KNOCK = 4, NOTE = 8, CLAP = 16, SONG = 32, UNKNOWN = 64 };

static ba_app_t *app;
static char source[BA_SOURCE_MAX + 1];
static ba_input_t in;
static uint16_t glass[BA_SCREEN * BA_SCREEN];
/* seconds of a recording asked for, and how far it is; then of playing it */
static float record_for, recorded = -1, replay_left;
/* seen over all the pictures: how far from the middle anything was drawn, words the round edge cut, things left out */
static float reach;
static char cut[BA_TEXT_BYTES + 1];
static int dropped;

static void *give(void *ctx, void *p, size_t old_size, size_t new_size)
{
    (void) ctx;
    (void) old_size;
    if (new_size == 0) {
        free(p);
        return NULL;
    }
    return realloc(p, new_size);
}

/* No timer in here: an app that loops is ended from outside, with the thread */
static void arm(void *ctx, int ms)
{
    (void) ctx;
    (void) ms;
}

static void disarm(void *ctx)
{
    (void) ctx;
}

static void record(void *ctx, float seconds)
{
    (void) ctx;
    record_for = seconds;
    recorded = 0;
}

static void replay(void *ctx, float speed)
{
    (void) ctx;
    replay_left = record_for / speed;
}

static const ba_host_t host = { .alloc = give, .arm = arm, .disarm = disarm, .record = record, .replay = replay };

char *EXPORT(try_source)(void)
{
    return source;
}

/* 1 while the app runs */
int EXPORT(try_open)(int len, unsigned seed, int uses_mic)
{
    if (len < 0 || len > BA_SOURCE_MAX) return 0;
    app = ba_open(&host, source, (size_t) len, NULL, 0, seed, uses_mic != 0);
    return app != NULL && ba_error(app) == NULL;
}

static void look(const ba_frame_t *f)
{
    if (f->dropped > dropped) dropped = f->dropped;
    for (int i = 0; i < f->n; i++) {
        const ba_item_t *it = &f->item[i];
        float x0 = it->x0, y0 = it->y0, x1 = it->x1, y1 = it->y1;
        if (it->kind == BA_TEXT) {
            /* the letters themselves, not the roomier box they are painted in, and not clamped to the glass */
            x0 = it->look == 1 ? it->x : it->look == 2 ? it->x - it->w : it->x - it->w / 2;
            x1 = x0 + it->w;
            y0 = it->y - it->h * .4f;
            y1 = it->y + it->h * .4f;
        }
        const float dx = fmaxf(fabsf(x0 - 233), fabsf(x1 - 233)), dy = fmaxf(fabsf(y0 - 233), fabsf(y1 - 233));
        const float far = sqrtf(dx * dx + dy * dy);
        if (far > reach) reach = far;
        if (it->kind == BA_TEXT && far > 237) {
            const size_t n = it->count < BA_TEXT_BYTES ? it->count : BA_TEXT_BYTES;
            memcpy(cut, f->text + it->first, n);
            cut[n] = 0;
        }
    }
}

/* One picture. 1 while the app runs */
int EXPORT(try_step)(float dt, int fingers, float x, float y, int tapped, float tilt_x, float tilt_y, int what)
{
    if (!app) return 0;
    memset(&in, 0, sizeof in);
    in.fingers = fingers;
    in.finger[0] = (ba_finger_t){ x, y, 1 };
    in.finger[1] = (ba_finger_t){ BA_SCREEN - x, y, 2 };
    in.tapped = tapped != 0;
    in.tap_x = x;
    in.tap_y = y;
    in.tilt_x = tilt_x;
    in.tilt_y = tilt_y;
    in.accel[0] = tilt_x + (what & SHAKE ? 2.5f : 0);
    in.accel[1] = tilt_y;
    in.accel[2] = what & KNOCK ? 3 : sqrtf(fmaxf(0, 1 - tilt_x * tilt_x - tilt_y * tilt_y));
    in.gyro[2] = what & SPIN ? 720 : 0;
    in.shaken = (what & SHAKE) != 0;
    in.motions = 7; /* about 224 a second */
    for (int i = 0; i < in.motions; i++)
        for (int k = 0; k < 3; k++) {
            in.motion[i][k] = in.accel[k];
            in.motion[i][3 + k] = in.gyro[k];
        }
    const int unknown = what & UNKNOWN;
    in.hour = unknown ? -1 : 10;
    in.minute = 30;
    in.year = unknown ? 0 : 2027;
    in.month = 1;
    in.day = 2;
    in.weekday = 6;
    in.battery = unknown ? -1 : 82;
    in.weather = unknown ? -1 : BA_CLEAR;
    in.degrees = 18;
    in.daylight = true;
    in.mic_live = true;
    in.loud = .02f;
    if (what & (NOTE | SONG)) {
        in.loud = .4f;
        for (int i = 0; i < BA_BANDS; i++) in.band[i] = .2f + .2f * (float) (i % 4);
        for (int i = 0; i < BA_WAVE; i++) in.wave[i] = .4f * sinf((float) i / 3);
    }
    if (what & NOTE) {
        in.pitch_hz = 440;
        in.pitch_sure = .95f;
    }
    if (what & CLAP) {
        in.claps = 1;
        in.loud = .9f;
    }
    if (what & SONG) {
        in.song = true;
        for (int i = 0; i < BA_BANDS; i++) in.song_band[i] = in.band[i];
    }
    in.recorded = recorded;
    if (recorded >= 0 && (recorded += dt) >= record_for) recorded = -1;
    in.replaying = replay_left > 0;
    replay_left -= replay_left > 0 ? dt : 0;
    const int runs = ba_step(app, dt, &in) && ba_error(app) == NULL;
    if (runs) look(ba_frame(app));
    return runs;
}

/* The person starts talking to the Brick, and goes on with the app */
int EXPORT(try_pause)(void)
{
    return app && ba_pause(app) && ba_back(app) && ba_error(app) == NULL;
}

const char *EXPORT(try_error)(void)
{
    return app ? ba_error(app) : "no memory to start it";
}

float EXPORT(try_reach)(void)
{
    return reach;
}

const char *EXPORT(try_cut)(void)
{
    return cut;
}

int EXPORT(try_dropped)(void)
{
    return dropped;
}

/* The last picture as the device paints it: 466 by 466 points of RGB565 */
const uint16_t *EXPORT(try_paint)(void)
{
    ba_paint(ba_frame(app), glass, 0, 0, BA_SCREEN, BA_SCREEN);
    return glass;
}
