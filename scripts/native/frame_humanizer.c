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

static int has_local_motion(const Frame *a, const Frame *b, int dw, int dh) {
    int total = dw * dh;
    int min_moved = total / 1000;
    if (min_moved < 3) min_moved = 3;
    int moved = 0;
    for (int i = 0; i < total; i++) {
        if (abs((int)a->ds[i] - (int)b->ds[i]) >= 7) {
            moved++;
            if (moved >= min_moved) return 1;
        }
    }
    return 0;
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

static void estimate_mv(
    const Frame *f0,
    const Frame *f1,
    int w,
    int h,
    int dw,
    int dh,
    int bw,
    int bh,
    int16_t *mvx,
    int16_t *mvy,
    uint8_t *mv_bad
) {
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
                    int sad = (dist <= 2) ? 0 : dist * 2;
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
                    int sad = (dist <= 2) ? 0 : dist * 2;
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
            int max_fh = fh_lim(h), max_fw = fw_lim(w);

            /* Full-res zero-motion baseline so flat/ambiguous blocks never teleport random pixels */
            int f_zero_sad = 0;
            int f_samples = 0;
            for (int j = 0; j < 16 && fy0 + j < max_fh; j += 2) {
                const uint8_t *p0r = f0->y + (fy0 + j) * w + fx0;
                const uint8_t *p1r = f1->y + (fy0 + j) * w + fx0;
                for (int i = 0; i < 16 && fx0 + i < max_fw; i += 2) {
                    f_zero_sad += abs((int)p0r[i] - (int)p1r[i]);
                    f_samples++;
                }
            }
            int f_best_sad = f_zero_sad;
            int best_fx = 0, best_fy = 0;
            for (int rdy = -3; rdy <= 3; rdy++) {
                int ndy = gy + rdy;
                if (fy0 + ndy < 0 || fy0 + ndy + 16 > max_fh) continue;
                for (int rdx = -3; rdx <= 3; rdx++) {
                    int ndx = gx + rdx;
                    if (fx0 + ndx < 0 || fx0 + ndx + 16 > max_fw) continue;
                    int fsad = (abs(ndx) + abs(ndy)) * 3;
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

            /* Reject unreliable/ambiguous motion vectors to eliminate block tearing & glitch artifacts */
            if (best_fx != 0 || best_fy != 0) {
                if (f_zero_sad <= 0 || f_best_sad >= (int)(f_zero_sad * 0.85)) {
                    best_fx = 0;
                    best_fy = 0;
                    f_best_sad = f_zero_sad;
                }
            }
            double avg_err = (f_samples > 0) ? ((double)f_best_sad / (double)f_samples) : 0.0;
            mvx[by * bw + bx] = (int16_t)best_fx;
            mvy[by * bw + bx] = (int16_t)best_fy;
            mv_bad[by * bw + bx] = (avg_err > 18.0) ? 1 : 0;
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

static inline float cubic_hermite(float p0, float p1, float p2, float p3, float t) {
    float a = -0.5f * p0 + 1.5f * p1 - 1.5f * p2 + 0.5f * p3;
    float b = p0 - 2.5f * p1 + 2.0f * p2 - 0.5f * p3;
    float c = -0.5f * p0 + 0.5f * p2;
    return ((a * t + b) * t + c) * t + p1;
}

static inline uint8_t sample_bicubic(const uint8_t *img, int w, int h, float fx, float fy) {
    if (fx < 1.0f || fx >= (float)(w - 2) || fy < 1.0f || fy >= (float)(h - 2)) {
        return sample_bilinear(img, w, h, fx, fy);
    }
    int x0 = (int)fx, y0 = (int)fy;
    float dx = fx - x0, dy = fy - y0;
    float cols[4];
    for (int j = -1; j <= 2; j++) {
        const uint8_t *row = img + (y0 + j) * w + x0;
        cols[j + 1] = cubic_hermite((float)row[-1], (float)row[0], (float)row[1], (float)row[2], dx);
    }
    float v = cubic_hermite(cols[0], cols[1], cols[2], cols[3], dy);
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
    uint8_t *mv_bad = (uint8_t *)calloc((size_t)(bw * bh), sizeof(uint8_t));
    int mv_pair_k0 = -1;
    int same_cadence = (fabs(in_fps - out_fps) <= 0.85);

    uint8_t *oy = (uint8_t *)malloc((size_t)(w * h));
    uint8_t *ou = (uint8_t *)malloc((size_t)(hw * hh));
    uint8_t *ov = (uint8_t *)malloc((size_t)(hw * hh));

    /* Fixed per-sensor PRNU pattern (correlated 2x2 Bayer micro-footprint) */
    int8_t *prnu = (int8_t *)calloc((size_t)(w * h), 1);
    int8_t *prnu_c = (int8_t *)calloc((size_t)(hw * hh), 1);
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
            int cy_i = y >> 1, cx_i = x >> 1;
            if (cy_i < hh && cx_i < hw) {
                uint32_t rc = xorshift32(&rng) & 255U;
                prnu_c[cy_i * hw + cx_i] = (rc < 24U) ? -1 : ((rc > 231U) ? 1 : 0);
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
    int consec_dup_drop = 0;

    while (1) {
        int keep = 1;
        double dm0 = 0.0, dp0 = 0.0;
        check_frame_pair(k0, win[1], dw, dh, &dm0, &dp0);
        int is_dup_frame = ((dm0 < 0.45 && dp0 <= 1.0) || (dm0 < 0.28 && dp0 <= 2.0))
            && !has_local_motion(k0, win[1], dw, dh);
        if (is_dup_frame && consec_dup_drop < 2) {
            keep = 0;
            dropped_dup++;
            consec_dup_drop++;
            consec_blend_drop = 0;
        } else if (!eof) {
            consec_dup_drop = 0;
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
            consec_dup_drop = 0;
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
                float jx = 0.42f * sinf((float)(out_ts * 2.13)) + 0.24f * cosf((float)(out_ts * 5.31)) + 0.11f * sinf((float)(out_ts * 8.47));
                float jy = 0.36f * cosf((float)(out_ts * 1.79)) + 0.21f * sinf((float)(out_ts * 4.67)) + 0.10f * cosf((float)(out_ts * 7.23));
                float wt1 = sinf((float)(2.0 * M_PI * out_ts / p1));
                float wt2 = cosf((float)(2.0 * M_PI * out_ts / p2));

                double dmean = 0.0, dp90 = 0.0;
                /* Never run destructive block-MCFI morphing when input is already ~target FPS */
                int is_direct = same_cadence || (alpha <= 0.12f || alpha >= 0.88f);
                const Frame *direct_src = (alpha > 0.5f) ? k1 : k0;
                if (!is_direct) {
                    check_frame_pair(k0, k1, dw, dh, &dmean, &dp90);
                    if (dmean > 18.0 || dp90 > 42.0) {
                        is_direct = 1;
                        direct_src = (alpha < 0.5f) ? k0 : k1;
                        if (direct_src->idx == last_direct_idx && alpha > 0.20f) {
                            direct_src = k1;
                        }
                    } else if (mv_pair_k0 != k0->idx) {
                        estimate_mv(k0, k1, w, h, dw, dh, bw, bh, mvx, mvy, mv_bad);
                        mv_pair_k0 = k0->idx;
                    }
                }
                if (is_direct) {
                    last_direct_idx = direct_src->idx;
                } else {
                    last_direct_idx = -1;
                }

                /* Emit Luma with smooth bicubic warp + occlusion-aware MCFI + PRNU + Bayer 2x2 unit-variance CMOS shot/read grain */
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
                            base_v = (float)sample_bicubic(direct_src->y, w, h, (float)x + wdx, (float)y + wdy);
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
                            float bad_w = (1.0f - dx_b) * (1.0f - dy_b) * mv_bad[by0 * bw + bx0]
                                        + dx_b * (1.0f - dy_b) * mv_bad[by0 * bw + bx1]
                                        + (1.0f - dx_b) * dy_b * mv_bad[by1 * bw + bx0]
                                        + dx_b * dy_b * mv_bad[by1 * bw + bx1];
                            float src_x0 = (float)x - alpha * vx + wdx;
                            float src_y0 = (float)y - alpha * vy + wdy;
                            float src_x1 = (float)x + (1.0f - alpha) * vx + wdx;
                            float src_y1 = (float)y + (1.0f - alpha) * vy + wdy;
                            float p0 = (float)sample_bicubic(k0->y, w, h, src_x0, src_y0);
                            float p1s = (float)sample_bicubic(k1->y, w, h, src_x1, src_y1);
                            float adiff = fabsf(p0 - p1s);
                            float blend_v = (1.0f - alpha) * p0 + alpha * p1s;
                            /* Use crisp un-warped nearest frame on fallback so edges/text never tear */
                            float nearest_v = (alpha < 0.5f)
                                ? (float)sample_bicubic(k0->y, w, h, (float)x + wdx, (float)y + wdy)
                                : (float)sample_bicubic(k1->y, w, h, (float)x + wdx, (float)y + wdy);
                            float w_diff = (adiff <= 10.0f) ? 1.0f : ((adiff >= 24.0f) ? 0.0f : (24.0f - adiff) / 14.0f);
                            float w_rel = (bad_w >= 0.45f) ? 0.0f : (1.0f - (bad_w / 0.45f));
                            float w_occ = w_diff * w_rel;
                            base_v = w_occ * blend_v + (1.0f - w_occ) * nearest_v;
                        }

                        /* Unit-variance luma-coupled Poisson shot + read noise with 2x2 Bayer micro-correlation */
                        float u1 = ((float)(xorshift32(&rng) & 0xFFFFU) / 32768.0f) - 1.0f;
                        float u2 = ((float)(xorshift32(&rng) & 0xFFFFU) / 32768.0f) - 1.0f;
                        float raw_n = (u1 + u2) * 1.224745f;
                        float corr_n = (0.72f * raw_n + 0.36f * prev_n + 0.34f * shot_row[x]) * 1.144f;
                        prev_n = raw_n;
                        shot_row[x] = raw_n;
                        float sigma = grain_amp * (0.42f + 0.68f * sqrtf(fmaxf(0.04f, base_v / 255.0f)));
                        int iv = (int)(base_v + sigma * corr_n + 0.5f) + prnu[y * w + x];
                        oy[y * w + x] = (uint8_t)(iv < 0 ? 0 : (iv > 255 ? 255 : iv));
                    }
                }

                /* Emit Chroma U/V along same motion + occlusion-aware blend + subtle Bayer chroma PRNU & shot jitter */
                for (int y = 0; y < hh; y++) {
                    int fy = y * 2;
                    float ey = env_y[fy < h ? fy : h - 1];
                    float cy = cos_y[fy < h ? fy : h - 1];
                    float fby = (fy / 16.0f) - 0.5f;
                    if (fby < 0.0f) fby = 0.0f;
                    if (fby > (float)(bh - 1) - 0.001f) fby = (float)(bh - 1) - 0.001f;
                    int by0 = (int)fby, by1 = (by0 + 1 < bh) ? (by0 + 1) : by0;
                    float dy_b = fby - by0;

                    for (int x = 0; x < hw; x++) {
                        int fx = x * 2;
                        float env = env_x[fx < w ? fx : w - 1] * ey;
                        float wdx = 0.5f * (jx * env + warp_ax * env * (0.65f * sin_x[fx < w ? fx : w - 1] * wt1 + 0.35f * cy * wt2));
                        float wdy = 0.5f * (jy * env + warp_ay * env * (0.65f * cy * wt2 + 0.35f * sin_x[fx < w ? fx : w - 1] * wt1));

                        float cu, cv;
                        if (is_direct) {
                            cu = (float)sample_bilinear(direct_src->u, hw, hh, (float)x + wdx, (float)y + wdy);
                            cv = (float)sample_bilinear(direct_src->v, hw, hh, (float)x + wdx, (float)y + wdy);
                        } else {
                            float fbx = (fx / 16.0f) - 0.5f;
                            if (fbx < 0.0f) fbx = 0.0f;
                            if (fbx > (float)(bw - 1) - 0.001f) fbx = (float)(bw - 1) - 0.001f;
                            int bx0 = (int)fbx, bx1 = (bx0 + 1 < bw) ? (bx0 + 1) : bx0;
                            float dx_b = fbx - bx0;
                            float vx = 0.5f * ((1.0f - dx_b) * (1.0f - dy_b) * mvx[by0 * bw + bx0]
                                             + dx_b * (1.0f - dy_b) * mvx[by0 * bw + bx1]
                                             + (1.0f - dx_b) * dy_b * mvx[by1 * bw + bx0]
                                             + dx_b * dy_b * mvx[by1 * bw + bx1]);
                            float vy = 0.5f * ((1.0f - dx_b) * (1.0f - dy_b) * mvy[by0 * bw + bx0]
                                             + dx_b * (1.0f - dy_b) * mvy[by0 * bw + bx1]
                                             + (1.0f - dx_b) * dy_b * mvy[by1 * bw + bx0]
                                             + dx_b * dy_b * mvy[by1 * bw + bx1]);
                            float bad_w = (1.0f - dx_b) * (1.0f - dy_b) * mv_bad[by0 * bw + bx0]
                                        + dx_b * (1.0f - dy_b) * mv_bad[by0 * bw + bx1]
                                        + (1.0f - dx_b) * dy_b * mv_bad[by1 * bw + bx0]
                                        + dx_b * dy_b * mv_bad[by1 * bw + bx1];
                            float u0 = (float)sample_bilinear(k0->u, hw, hh, (float)x - alpha * vx + wdx, (float)y - alpha * vy + wdy);
                            float u1c = (float)sample_bilinear(k1->u, hw, hh, (float)x + (1.0f - alpha) * vx + wdx, (float)y + (1.0f - alpha) * vy + wdy);
                            float v0 = (float)sample_bilinear(k0->v, hw, hh, (float)x - alpha * vx + wdx, (float)y - alpha * vy + wdy);
                            float v1c = (float)sample_bilinear(k1->v, hw, hh, (float)x + (1.0f - alpha) * vx + wdx, (float)y + (1.0f - alpha) * vy + wdy);
                            float nu = (alpha < 0.5f)
                                ? (float)sample_bilinear(k0->u, hw, hh, (float)x + wdx, (float)y + wdy)
                                : (float)sample_bilinear(k1->u, hw, hh, (float)x + wdx, (float)y + wdy);
                            float nv = (alpha < 0.5f)
                                ? (float)sample_bilinear(k0->v, hw, hh, (float)x + wdx, (float)y + wdy)
                                : (float)sample_bilinear(k1->v, hw, hh, (float)x + wdx, (float)y + wdy);
                            float cdiff = fabsf(u0 - u1c) + fabsf(v0 - v1c);
                            /* Smooth continuous chroma blend coherent with MV reliability (zero binary color blotches) */
                            float wc_diff = (cdiff <= 6.0f) ? 1.0f : ((cdiff >= 18.0f) ? 0.0f : (18.0f - cdiff) / 12.0f);
                            float wc_rel = (bad_w >= 0.45f) ? 0.0f : (1.0f - (bad_w / 0.45f));
                            float wc = wc_diff * wc_rel;
                            cu = wc * ((1.0f - alpha) * u0 + alpha * u1c) + (1.0f - wc) * nu;
                            cv = wc * ((1.0f - alpha) * v0 + alpha * v1c) + (1.0f - wc) * nv;
                        }
                        uint32_t rc = xorshift32(&rng) & 255U;
                        int8_t pc = prnu_c[y * hw + x];
                        int ju = (int)(cu + 0.5f) + pc + ((rc < 34U) ? -1 : ((rc > 221U) ? 1 : 0));
                        int jv = (int)(cv + 0.5f) - pc + ((rc >= 96U && rc < 130U) ? 1 : ((rc >= 130U && rc < 164U) ? -1 : 0));
                        ou[y * hw + x] = (uint8_t)(ju < 16 ? 16 : (ju > 240 ? 240 : ju));
                        ov[y * hw + x] = (uint8_t)(jv < 16 ? 16 : (jv > 240 ? 240 : jv));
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
    free(mvx); free(mvy); free(mv_bad); free(oy); free(ou); free(ov);
    free(prnu); free(prnu_c); free(env_x); free(env_y); free(sin_x); free(cos_y); free(shot_row);
    return 0;
}
