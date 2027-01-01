/*
 * The device's app engine (brick_app.c) as a WebAssembly module, for the bot server's try of an app before it is kept
 * (apps contract, A10). Built by build.sh from the engine's own sources: this file only gives it memory and a few calls.
 * The module has no files, network or clock of its own, and the host ends it by ending the thread it runs in.
 */
#include <stdlib.h>
#include <string.h>

#include "brick_app.h"

#define EXPORT(name) __attribute__((export_name(#name))) name

static ba_app_t *app;
static char source[BA_SOURCE_MAX + 1];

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

static const ba_host_t host = { .alloc = give, .arm = arm, .disarm = disarm };

char *EXPORT(try_source)(void)
{
    return source;
}

/* 1 while the app runs */
int EXPORT(try_open)(int len, unsigned seed)
{
    if (len < 0 || len > BA_SOURCE_MAX) return 0;
    app = ba_open(&host, source, (size_t) len, NULL, 0, seed);
    return app != NULL && ba_error(app) == NULL;
}

int EXPORT(try_step)(float dt, int touching, int tapped, float x, float y, float tilt_x, float tilt_y, int hour, int minute)
{
    if (!app) return 0;
    const ba_input_t in = { .touching = touching, .tapped = tapped, .x = x, .y = y, .tilt_x = tilt_x, .tilt_y = tilt_y,
                            .hour = hour, .minute = minute };
    return ba_step(app, dt, &in) && ba_error(app) == NULL;
}

const char *EXPORT(try_error)(void)
{
    return app ? ba_error(app) : "no memory to start it";
}

/* The frame as the host reads it: see tryWorker.ts */
const ba_frame_t *EXPORT(try_frame)(void)
{
    return app ? ba_frame(app) : NULL;
}

int EXPORT(try_item_size)(void)
{
    return (int) sizeof(ba_item_t);
}

int EXPORT(try_items_at)(void)
{
    return (int) offsetof(ba_frame_t, item);
}

int EXPORT(try_text_at)(void)
{
    return (int) offsetof(ba_frame_t, text);
}
