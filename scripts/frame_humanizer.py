#!/usr/bin/env python3
"""
MetaCleaner Frame-by-Frame De-Ghost, De-Duplicate & Sensor CMOS Humanizer (V1.0):
1. Checks every video frame (frame-by-frame sliding window) for:
   - Exact/near-duplicate pulldown & trailing freeze frames (d_mean < 0.72 & d_p90 < 2.8)
   - Alpha-blended double-exposure ghost frames created by naive temporal blending
     (blend_ratio < 0.68 with sharpness dip or < 0.58 strong blend)
2. Deletes offending frames frame-by-frame, preserving only sharp unique keyframes.
3. Resynthesizes smooth 30fps CFR frames via Bidirectional Block Motion-Compensated
   Interpolation (16x16 blocks, 3x3 median MV smoothing, occlusion guard -> zero ghosting).
4. Applies true sub-pixel bilinear time-varying zero-crop micro-warp + aperiodic handheld
   micro-drift + authentic CMOS fixed-pattern PRNU + luma-coupled 2x2 Bayer shot noise.

Compiles a streaming C99 binary via /usr/bin/gcc -O3 (~20-35s full 10s 1080p pipe, <30MB RAM).
"""

import os
import sys
import json
import math
import shutil
import hashlib
import subprocess

_C_FRAME_SOURCE = r"""
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <math.h>

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

static uint32_t xorshift32(uint32_t *s) {
    uint32_t x = *s;
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    *s = x;
    return x;
}

typedef struct {
    int idx;
    double ts;
    uint8_t *y;
    uint8_t *u;
    uint8_t *v;
    uint8_t *ds; /* 4x downsampled luma (W/4 x H/4) */
    double sharp;
    int valid;
} Frame;

static Frame *alloc_frame(int w, int h) {
    Frame *f = (Frame *)calloc(1, sizeof(Frame));
    if (!f) return NULL;
    int ysz = w * h;
    int uvsz = (w / 2) * (h / 2);
    int dw = w / 4, dh = h / 4;
    f->y = (uint8_t *)malloc((size_t)ysz);
    f->u = (uint8_t *)malloc((size_t)uvsz);
    f->v = (uint8_t *)malloc((size_t)uvsz);
    f->ds = (uint8_t *)malloc((size_t)(dw * dh));
    if (!f->y || !f->u || !f->v || !f->ds) return NULL;
    return f;
}

static void free_frame(Frame *f) {
    if (!f) return;
    free(f->y);
    free(f->u);
    free(f->v);
    free(f->ds);
    free(f);
}

static void copy_frame(Frame *dst, const Frame *src, int w, int h) {
    int dw = w / 4, dh = h / 4;
    memcpy(dst->y, src->y, (size_t)(w * h));
    memcpy(dst->u, src->u, (size_t)((w / 2) * (h / 2)));
    memcpy(dst->v, src->v, (size_t)((w / 2) * (h / 2)));
    memcpy(dst->ds, src->ds, (size_t)(dw * dh));
    dst->idx = src->idx;
    dst->ts = src->ts;
    dst->sharp = src->sharp;
    dst->valid = src->valid;
}

static int read_frame(FILE *fp, Frame *f, int w, int h, int idx, double in_fps) {
    int ysz = w * h;
    int uvsz = (w / 2) * (h / 2);
    if (fread(f->y, 1, (size_t)ysz, fp) != (size_t)ysz) return 0;
    if (fread(f->u, 1, (size_t)uvsz, fp) != (size_t)uvsz) return 0;
    if (fread(f->v, 1, (size_t)uvsz, fp) != (size_t)uvsz) return 0;
    f->idx = idx;
    f->ts = (double)idx / in_fps;
    f->valid = 1;
    int dw = w / 4, dh = h / 4;
    double sh = 0.0;
    int sh_cnt = 0;
    for (int dy = 0; dy < dh; dy++) {
        int y0 = dy * 4;
        const uint8_t *r0 = f->y + y0 * w;
        const uint8_t *r1 = r0 + w;
        const uint8_t *r2 = r1 + w;
        const uint8_t *r3 = r2 + w;
        int in_roi_y = (dy > dh / 8 && dy < 7 * dh / 8 && y0 + 2 < h);
        for (int dx = 0; dx < dw; dx++) {
            int x0 = dx * 4;
            int s = r0[x0] + r0[x0 + 1] + r0[x0 + 2] + r0[x0 + 3]
                  + r1[x0] + r1[x0 + 1] + r1[x0 + 2] + r1[x0 + 3]
                  + r2[x0] + r2[x0 + 1] + r2[x0 + 2] + r2[x0 + 3]
                  + r3[x0] + r3[x0 + 1] + r3[x0 + 2] + r3[x0 + 3];
            f->ds[dy * dw + dx] = (uint8_t)(s >> 4);
            if (in_roi_y && dx > dw / 8 && dx < 7 * dw / 8 && x0 + 2 < w) {
                sh += abs((int)r0[x0] - (int)r0[x0 + 2]) + abs((int)r0[x0] - (int)r2[x0]);
                sh_cnt++;
            }
        }
    }
    f->sharp = sh_cnt > 0 ? sh / (double)sh_cnt : 0.0;
    return 1;
}

static void check_frame_pair(const Frame *a, const Frame *b, int dw, int dh, double *out_mean, double *out_p90) {
    int x0 = dw * 15 / 100, x1 = dw * 85 / 100;
    int y0 = dh * 20 / 100, y1 = dh * 80 / 100;
    long sum = 0;
    int cnt = 0;
    int hist[256] = {0};
    for (int y = y0; y < y1; y++) {
        for (int x = x0; x < x1; x++) {
            int d = abs((int)a->ds[y * dw + x] - (int)b->ds[y * dw + x]);
            sum += d;
            if (d < 256) hist[d]++;
            cnt++;
        }
    }
    *out_mean = cnt > 0 ? (double)sum / (double)cnt : 0.0;
    int target = (int)(cnt * 0.90), acc = 0, p90 = 0;
    for (int i = 0; i < 256; i++) {
        acc += hist[i];
        if (acc >= target) { p90 = i; break; }
    }
    *out_p90 = (double)p90;
}

static double check_blend_ratio(const Frame *prev, const Frame *cur, const Frame *next, int dw, int dh, double *out_mind) {
    int x0 = dw * 15 / 100, x1 = dw * 85 / 100;
    int y0 = dh * 20 / 100, y1 = dh * 80 / 100;
    long dp = 0, dn = 0;
    long db[7] = {0};
    int cnt = 0;
    for (int y = y0; y < y1; y++) {
        for (int x = x0; x < x1; x++) {
            int k = y * dw + x;
            int p = prev->ds[k], c = cur->ds[k], n = next->ds[k];
            dp += abs(c - p);
            dn += abs(n - c);
            for (int a = 0; a < 7; a++) {
                int w1 = a + 2;
                int pred = (w1 * p + (10 - w1) * n + 5) / 10;
                db[a] += abs(c - pred);
            }
            cnt++;
        }
    }
    long mind = dp < dn ? dp : dn;
    *out_mind = cnt > 0 ? (double)mind / (double)cnt : 0.0;
    if (mind < (long)(cnt * 1.25)) return 1.0;
    long minb = db[0];
    for (int a = 1; a < 7; a++) {
        if (db[a] < minb) minb = db[a];
    }
    return (double)minb / (double)mind;
}

static inline int fw_lim(int v) { return v; }
static inline int fh_lim(int v) { return v; }

static void estimate_mv(const Frame *f0, const Frame *f1, int w, int h, int dw, int dh, int bw, int bh, int16_t *mvx, int16_t *mvy) {
    const int bs = 4;
    const int R = 10; /* +/- 40 full-res px */
    for (int by = 0; by < bh; by++) {
        for (int bx = 0; bx < bw; bx++) {
            int sx = bx * bs;
            int sy = by * bs;
            int zero_sad = 0;
            for (int j = 0; j < bs && sy + j < dh; j++) {
                for (int i = 0; i < bs && sx + i < dw; i++) {
                    zero_sad += abs((int)f0->ds[(sy + j) * dw + (sx + i)] - (int)f1->ds[(sy + j) * dw + (sx + i)]);
                }
            }
            int best_sad = zero_sad;
            int best_dx = 0, best_dy = 0;

            for (int dy = -R; dy <= R; dy += 2) {
                if (sy + dy < 0 || sy + dy + bs > dh) continue;
                for (int dx = -R; dx <= R; dx += 2) {
                    if (sx + dx < 0 || sx + dx + bs > dw) continue;
                    int dist = abs(dx) + abs(dy);
                    int sad = (dist <= 2) ? 0 : dist;
                    for (int j = 0; j < bs; j++) {
                        for (int i = 0; i < bs; i++) {
                            sad += abs((int)f0->ds[(sy + j) * dw + (sx + i)] - (int)f1->ds[(sy + j + dy) * dw + (sx + i + dx)]);
                        }
                    }
                    if (sad < best_sad) { best_sad = sad; best_dx = dx; best_dy = dy; }
                }
            }
            int cdx = best_dx, cdy = best_dy;
            for (int dy = cdy - 1; dy <= cdy + 1; dy++) {
                if (sy + dy < 0 || sy + dy + bs > dh) continue;
                for (int dx = cdx - 1; dx <= cdx + 1; dx++) {
                    if (sx + dx < 0 || sx + dx + bs > dw) continue;
                    int dist = abs(dx) + abs(dy);
                    int sad = (dist <= 2) ? 0 : dist;
                    for (int j = 0; j < bs; j++) {
                        for (int i = 0; i < bs; i++) {
                            sad += abs((int)f0->ds[(sy + j) * dw + (sx + i)] - (int)f1->ds[(sy + j + dy) * dw + (sx + i + dx)]);
                        }
                    }
                    if (sad < best_sad) { best_sad = sad; best_dx = dx; best_dy = dy; }
                }
            }
            int gx = best_dx * 4, gy = best_dy * 4;
            int fx0 = bx * 16, fy0 = by * 16;
            int f_best_sad = 0x3FFFFFFF;
            int best_fx = gx, best_fy = gy;
            int max_fh = fh_lim(h), max_fw = fw_lim(w);
            for (int rdy = -3; rdy <= 3; rdy++) {
                int ndy = gy + rdy;
                if (fy0 + ndy < 0 || fy0 + ndy + 16 > max_fh) continue;
                for (int rdx = -3; rdx <= 3; rdx++) {
                    int ndx = gx + rdx;
                    if (fx0 + ndx < 0 || fx0 + ndx + 16 > max_fw) continue;
                    int fsad = (abs(ndx) + abs(ndy)) * 2;
                    for (int j = 0; j < 16; j += 2) {
                        const uint8_t *p0r = f0->y + (fy0 + j) * w + fx0;
                        const uint8_t *p1r = f1->y + (fy0 + j + ndy) * w + (fx0 + ndx);
                        for (int i = 0; i < 16; i += 2) {
                            fsad += abs((int)p0r[i] - (int)p1r[i]);
                        }
                    }
                    if (fsad < f_best_sad) {
                        f_best_sad = fsad;
                        best_fx = ndx;
                        best_fy = ndy;
                    }
                }
            }
            mvx[by * bw + bx] = (int16_t)best_fx;
            mvy[by * bw + bx] = (int16_t)best_fy;
        }
    }

    int16_t *tx = (int16_t *)malloc((size_t)(bw * bh) * sizeof(int16_t));
    int16_t *ty = (int16_t *)malloc((size_t)(bw * bh) * sizeof(int16_t));
    if (!tx || !ty) { free(tx); free(ty); return; }
    memcpy(tx, mvx, (size_t)(bw * bh) * sizeof(int16_t));
    memcpy(ty, mvy, (size_t)(bw * bh) * sizeof(int16_t));
    for (int by = 1; by < bh - 1; by++) {
        for (int bx = 1; bx < bw - 1; bx++) {
            int16_t ax[9], ay[9];
            int k = 0;
            for (int j = -1; j <= 1; j++) {
                for (int i = -1; i <= 1; i++) {
                    ax[k] = tx[(by + j) * bw + (bx + i)];
                    ay[k] = ty[(by + j) * bw + (bx + i)];
                    k++;
                }
            }
            for (int a = 0; a < 8; a++) {
                for (int b = a + 1; b < 9; b++) {
                    if (ax[b] < ax[a]) { int16_t t = ax[a]; ax[a] = ax[b]; ax[b] = t; }
                    if (ay[b] < ay[a]) { int16_t t = ay[a]; ay[a] = ay[b]; ay[b] = t; }
                }
            }
            mvx[by * bw + bx] = ax[4];
            mvy[by * bw + bx] = ay[4];
        }
    }
    free(tx);
    free(ty);
}

static inline uint8_t sample_bilinear(const uint8_t *img, int w, int h, float fx, float fy) {
    if (fx < 0.0f) fx = 0.0f; else if (fx > (float)(w - 1) - 0.001f) fx = (float)(w - 1) - 0.001f;
    if (fy < 0.0f) fy = 0.0f; else if (fy > (float)(h - 1) - 0.001f) fy = (float)(h - 1) - 0.001f;
    int x0 = (int)fx, y0 = (int)fy;
    float dx = fx - x0, dy = fy - y0;
    const uint8_t *r0 = img + y0 * w + x0;
    const uint8_t *r1 = r0 + w;
    float v = (1.0f - dx) * (1.0f - dy) * r0[0]
            + dx * (1.0f - dy) * r0[1]
            + (1.0f - dx) * dy * r1[0]
            + dx * dy * r1[1];
    int iv = (int)(v + 0.5f);
    return (uint8_t)(iv < 0 ? 0 : (iv > 255 ? 255 : iv));
}

int main(int argc, char **argv) {
    if (argc < 8) {
        fprintf(stderr, "Usage: %s <w> <h> <in_fps> <out_fps> <warp_ax> <warp_ay> <grain_amp> <seed>\n", argv[0]);
        return 1;
    }
    int w = atoi(argv[1]);
    int h = atoi(argv[2]);
    double in_fps = atof(argv[3]);
    double out_fps = atof(argv[4]);
    float warp_ax = (float)atof(argv[5]);
    float warp_ay = (float)atof(argv[6]);
    float grain_amp = (float)atof(argv[7]);
    uint32_t seed = (argc >= 9) ? (uint32_t)strtoul(argv[8], NULL, 10) : 2463534242U;
    if (seed == 0) seed = 2463534242U;
    if (w < 64 || h < 64 || in_fps < 1.0 || out_fps < 1.0) return 2;

    int dw = w / 4, dh = h / 4;
    int bw = dw / 4, bh = dh / 4;
    int hw = w / 2, hh = h / 2;

    Frame *win[3] = { alloc_frame(w, h), alloc_frame(w, h), alloc_frame(w, h) };
    Frame *k0 = alloc_frame(w, h);
    Frame *k1 = alloc_frame(w, h);
    if (!win[0] || !win[1] || !win[2] || !k0 || !k1) return 3;

    int rcnt = 0;
    while (rcnt < 3 && read_frame(stdin, win[rcnt], w, h, rcnt, in_fps)) rcnt++;
    if (rcnt < 2) return 4;

    copy_frame(k0, win[0], w, h);

    int16_t *mvx = (int16_t *)calloc((size_t)(bw * bh), sizeof(int16_t));
    int16_t *mvy = (int16_t *)calloc((size_t)(bw * bh), sizeof(int16_t));
    int mv_pair_k0 = -1;

    uint8_t *oy = (uint8_t *)malloc((size_t)(w * h));
    uint8_t *ou = (uint8_t *)malloc((size_t)(hw * hh));
    uint8_t *ov = (uint8_t *)malloc((size_t)(hw * hh));

    /* Fixed per-sensor PRNU pattern (correlated 2x2 Bayer micro-footprint) */
    int8_t *prnu = (int8_t *)calloc((size_t)(w * h), 1);
    /* Smooth warp spatial envelope precomputed for zero-border-crop warp */
    float *env_x = (float *)malloc((size_t)w * sizeof(float));
    float *env_y = (float *)malloc((size_t)h * sizeof(float));
    float *sin_x = (float *)malloc((size_t)w * sizeof(float));
    float *cos_y = (float *)malloc((size_t)h * sizeof(float));

    uint32_t rng = seed;
    for (int y = 0; y < h; y++) {
        float ny = (float)y / (float)(h - 1);
        env_y[y] = powf(fmaxf(0.0f, sinf((float)M_PI * ny)), 0.45f);
        cos_y[y] = cosf(2.2f * (float)M_PI * ny + 0.7f);
    }
    for (int x = 0; x < w; x++) {
        float nx = (float)x / (float)(w - 1);
        env_x[x] = powf(fmaxf(0.0f, sinf((float)M_PI * nx)), 0.45f);
        sin_x[x] = sinf(2.4f * (float)M_PI * nx + 1.1f);
    }
    for (int y = 0; y < h; y += 2) {
        for (int x = 0; x < w; x += 2) {
            uint32_t r = xorshift32(&rng) & 255U;
            int8_t base = (r < 36U) ? -1 : ((r > 219U) ? 1 : 0);
            prnu[y * w + x] = base;
            if (x + 1 < w) prnu[y * w + x + 1] = base;
            if (y + 1 < h) {
                prnu[(y + 1) * w + x] = base;
                if (x + 1 < w) prnu[(y + 1) * w + x + 1] = base;
            }
        }
    }

    float *shot_row = (float *)calloc((size_t)(w + 2), sizeof(float));

    double p1 = 3.71, p2 = 1.93;
    int dropped_blend = 0, dropped_dup = 0, kept = 1, emitted = 0, frames_in = rcnt;
    int next_idx = rcnt;
    double out_ts = 0.0;
    double out_dt = 1.0 / out_fps;
    int eof = (rcnt < 3);
    int last_direct_idx = -1;
    int consec_blend_drop = 0;

    while (1) {
        int keep = 1;
        double dm0 = 0.0, dp0 = 0.0;
        check_frame_pair(k0, win[1], dw, dh, &dm0, &dp0);
        if (dm0 < 0.72 && dp0 < 2.8) {
            keep = 0;
            dropped_dup++;
            consec_blend_drop = 0;
        } else if (!eof) {
            double mind = 0.0;
            /* Always compare candidate against k0 (last KEPT sharp frame), never a dropped ghost! */
            double br = check_blend_ratio(k0, win[1], win[2], dw, dh, &mind);
            double avg_sh = 0.5 * (k0->sharp + win[2]->sharp);
            int is_real_ghost = (mind > 1.30) && (
                (br < 0.56 && win[1]->sharp < avg_sh * 0.945) ||
                (br < 0.42 && win[1]->sharp < avg_sh * 0.990)
            );
            /* Also catch double-blend pairs by capping consecutive blend drops to 1 */
            if (is_real_ghost && consec_blend_drop < 1) {
                keep = 0;
                dropped_blend++;
                consec_blend_drop++;
            } else {
                consec_blend_drop = 0;
            }
        } else {
            consec_blend_drop = 0;
        }

        if (keep) {
            kept++;
            copy_frame(k1, win[1], w, h);

            while (out_ts < k1->ts - 1e-6 || (eof && out_ts <= k1->ts + 1e-6)) {
                double span = k1->ts - k0->ts;
                float alpha = (span > 1e-5) ? (float)((out_ts - k0->ts) / span) : 0.0f;
                if (alpha < 0.0f) alpha = 0.0f;
                if (alpha > 1.0f) alpha = 1.0f;

                /* Handheld organic micro-drift + zero-border-crop sub-pixel smooth warp */
                float jx = 0.26f * sinf((float)(out_ts * 2.31)) + 0.14f * cosf((float)(out_ts * 5.73));
                float jy = 0.22f * cosf((float)(out_ts * 1.87)) + 0.13f * sinf((float)(out_ts * 4.91));
                float wt1 = sinf((float)(2.0 * M_PI * out_ts / p1));
                float wt2 = cosf((float)(2.0 * M_PI * out_ts / p2));

                double dmean = 0.0, dp90 = 0.0;
                int is_direct = (alpha < 0.04f || alpha > 0.96f);
                const Frame *direct_src = (alpha > 0.5f) ? k1 : k0;
                if (!is_direct) {
                    check_frame_pair(k0, k1, dw, dh, &dmean, &dp90);
                    if (dmean > 30.0) {
                        is_direct = 1;
                        direct_src = (alpha < 0.5f) ? k0 : k1;
                        if (direct_src->idx == last_direct_idx && alpha > 0.20f) {
                            direct_src = k1;
                        }
                    } else if (mv_pair_k0 != k0->idx) {
                        estimate_mv(k0, k1, w, h, dw, dh, bw, bh, mvx, mvy);
                        mv_pair_k0 = k0->idx;
                    }
                }
                if (is_direct) {
                    last_direct_idx = direct_src->idx;
                } else {
                    last_direct_idx = -1;
                }

                /* Emit Luma with smooth bilinear warp + razor-sharp MCFI (zero double-exposure averaging) + PRNU + Bayer 2x2 shot noise */
                for (int y = 0; y < h; y++) {
                    float ey = env_y[y];
                    float cy = cos_y[y];
                    float fby = (y / 16.0f) - 0.5f;
                    if (fby < 0.0f) fby = 0.0f;
                    if (fby > (float)(bh - 1) - 0.001f) fby = (float)(bh - 1) - 0.001f;
                    int by0 = (int)fby, by1 = (by0 + 1 < bh) ? (by0 + 1) : by0;
                    float dy_b = fby - by0;

                    float prev_n = 0.0f;
                    for (int x = 0; x < w; x++) {
                        float env = env_x[x] * ey;
                        float wdx = jx * env + warp_ax * env * (0.65f * sin_x[x] * wt1 + 0.35f * cy * wt2);
                        float wdy = jy * env + warp_ay * env * (0.65f * cy * wt2 + 0.35f * sin_x[x] * wt1);

                        float base_v;
                        if (is_direct) {
                            base_v = (float)sample_bilinear(direct_src->y, w, h, (float)x + wdx, (float)y + wdy);
                        } else {
                            float fbx = (x / 16.0f) - 0.5f;
                            if (fbx < 0.0f) fbx = 0.0f;
                            if (fbx > (float)(bw - 1) - 0.001f) fbx = (float)(bw - 1) - 0.001f;
                            int bx0 = (int)fbx, bx1 = (bx0 + 1 < bw) ? (bx0 + 1) : bx0;
                            float dx_b = fbx - bx0;
                            float vx = (1.0f - dx_b) * (1.0f - dy_b) * mvx[by0 * bw + bx0]
                                     + dx_b * (1.0f - dy_b) * mvx[by0 * bw + bx1]
                                     + (1.0f - dx_b) * dy_b * mvx[by1 * bw + bx0]
                                     + dx_b * dy_b * mvx[by1 * bw + bx1];
                            float vy = (1.0f - dx_b) * (1.0f - dy_b) * mvy[by0 * bw + bx0]
                                     + dx_b * (1.0f - dy_b) * mvy[by0 * bw + bx1]
                                     + (1.0f - dx_b) * dy_b * mvy[by1 * bw + bx0]
                                     + dx_b * dy_b * mvy[by1 * bw + bx1];
                            /* Motion-compensated nearest sharp frame avoids alpha-blend blur & double-exposure ghosting */
                            if (alpha < 0.5f) {
                                uint8_t p0 = sample_bilinear(k0->y, w, h, (float)x + alpha * vx + wdx, (float)y + alpha * vy + wdy);
                                uint8_t p1s = sample_bilinear(k1->y, w, h, (float)x - (1.0f - alpha) * vx + wdx, (float)y - (1.0f - alpha) * vy + wdy);
                                base_v = (abs((int)p0 - (int)p1s) <= 2) ? (0.75f * (float)p0 + 0.25f * (float)p1s) : (float)p0;
                            } else {
                                uint8_t p0 = sample_bilinear(k0->y, w, h, (float)x + alpha * vx + wdx, (float)y + alpha * vy + wdy);
                                uint8_t p1s = sample_bilinear(k1->y, w, h, (float)x - (1.0f - alpha) * vx + wdx, (float)y - (1.0f - alpha) * vy + wdy);
                                base_v = (abs((int)p0 - (int)p1s) <= 2) ? (0.25f * (float)p0 + 0.75f * (float)p1s) : (float)p1s;
                            }
                        }

                        /* Luma-coupled Poisson shot noise with gentle 2x2 Bayer spatial correlation */
                        float u1 = ((float)(xorshift32(&rng) & 0xFFFFU) / 32768.0f) - 1.0f;
                        float u2 = ((float)(xorshift32(&rng) & 0xFFFFU) / 32768.0f) - 1.0f;
                        float raw_n = 0.5f * (u1 + u2);
                        float corr_n = 0.56f * raw_n + 0.24f * prev_n + 0.20f * shot_row[x];
                        prev_n = raw_n;
                        shot_row[x] = raw_n;
                        float sigma = grain_amp * (0.55f + 0.55f * sqrtf(fmaxf(0.05f, base_v / 255.0f)));
                        int iv = (int)(base_v + sigma * corr_n + 0.5f) + prnu[y * w + x];
                        oy[y * w + x] = (uint8_t)(iv < 0 ? 0 : (iv > 255 ? 255 : iv));
                    }
                }

                /* Emit Chroma U/V along same motion + warp */
                for (int y = 0; y < hh; y++) {
                    int fy = y * 2;
                    float ey = env_y[fy < h ? fy : h - 1];
                    float cy = cos_y[fy < h ? fy : h - 1];
                    int by = fy / 16;
                    if (by >= bh) by = bh - 1;
                    for (int x = 0; x < hw; x++) {
                        int fx = x * 2;
                        float env = env_x[fx < w ? fx : w - 1] * ey;
                        float wdx = 0.5f * (jx * env + warp_ax * env * (0.65f * sin_x[fx < w ? fx : w - 1] * wt1 + 0.35f * cy * wt2));
                        float wdy = 0.5f * (jy * env + warp_ay * env * (0.65f * cy * wt2 + 0.35f * sin_x[fx < w ? fx : w - 1] * wt1));

                        if (is_direct) {
                            ou[y * hw + x] = sample_bilinear(direct_src->u, hw, hh, (float)x + wdx, (float)y + wdy);
                            ov[y * hw + x] = sample_bilinear(direct_src->v, hw, hh, (float)x + wdx, (float)y + wdy);
                        } else {
                            int bx = fx / 16;
                            if (bx >= bw) bx = bw - 1;
                            float vx = 0.5f * (float)mvx[by * bw + bx];
                            float vy = 0.5f * (float)mvy[by * bw + bx];
                            if (alpha < 0.5f) {
                                ou[y * hw + x] = sample_bilinear(k0->u, hw, hh, (float)x + alpha * vx + wdx, (float)y + alpha * vy + wdy);
                                ov[y * hw + x] = sample_bilinear(k0->v, hw, hh, (float)x + alpha * vx + wdx, (float)y + alpha * vy + wdy);
                            } else {
                                ou[y * hw + x] = sample_bilinear(k1->u, hw, hh, (float)x - (1.0f - alpha) * vx + wdx, (float)y - (1.0f - alpha) * vy + wdy);
                                ov[y * hw + x] = sample_bilinear(k1->v, hw, hh, (float)x - (1.0f - alpha) * vx + wdx, (float)y - (1.0f - alpha) * vy + wdy);
                            }
                        }
                    }
                }

                fwrite(oy, 1, (size_t)(w * h), stdout);
                fwrite(ou, 1, (size_t)(hw * hh), stdout);
                fwrite(ov, 1, (size_t)(hw * hh), stdout);
                emitted++;
                out_ts += out_dt;
            }
            copy_frame(k0, k1, w, h);
        }

        if (eof) break;
        Frame *rec = win[0];
        win[0] = win[1];
        win[1] = win[2];
        win[2] = rec;
        if (!read_frame(stdin, win[2], w, h, next_idx++, in_fps)) {
            eof = 1;
        } else {
            frames_in++;
        }
    }

    fprintf(stderr, "{\"ok\":true,\"engine\":\"c_frame_mcfi_v2\",\"frames_in\":%d,\"frames_kept\":%d,\"dropped_blend\":%d,\"dropped_dup\":%d,\"frames_out\":%d}\n",
        frames_in, kept, dropped_blend, dropped_dup, emitted);

    free_frame(win[0]); free_frame(win[1]); free_frame(win[2]);
    free_frame(k0); free_frame(k1);
    free(mvx); free(mvy); free(oy); free(ou); free(ov);
    free(prnu); free(env_x); free(env_y); free(sin_x); free(cos_y); free(shot_row);
    return 0;
}
"""

_BIN_CACHE_PATH = "/tmp/mc_frame_humanizer_v1"
_SRC_CACHE_PATH = "/tmp/mc_frame_humanizer_v1.c"


def ensure_frame_humanizer_binary() -> str | None:
    src_hash = hashlib.sha256(_C_FRAME_SOURCE.encode("utf-8")).hexdigest()[:16]
    bin_path = f"{_BIN_CACHE_PATH}_{src_hash}"
    if os.path.isfile(bin_path) and os.access(bin_path, os.X_OK):
        return bin_path
    gcc = shutil.which("gcc")
    if not gcc:
        return None
    try:
        src_path = f"{_SRC_CACHE_PATH}_{src_hash}.c"
        with open(src_path, "w", encoding="utf-8") as f:
            f.write(_C_FRAME_SOURCE)
        res = subprocess.run(
            [gcc, "-O3", src_path, "-lm", "-o", bin_path],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            timeout=25,
        )
        if res.returncode == 0 and os.path.isfile(bin_path):
            os.chmod(bin_path, 0o755)
            return bin_path
    except Exception:
        pass
    return None


if __name__ == "__main__":
    bp = ensure_frame_humanizer_binary()
    print(json.dumps({"ok": bool(bp), "binary": bp}))
